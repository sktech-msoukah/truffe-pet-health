// Chain scenarios of the dose engine over a small stateful emulation of the table [US-027] [FR-071] [FR-072]
// [NFR-023] [NFR-034] (CL-09; data-model 005-I, 005-J, 005-L, 10.7, T002 A3 to A7). The emulation checks the
// conditions the engine writes (`currentSeq = :k`, `#version = :sv`, `#state = :pending`, `attribute_not_exists`)
// and applies the effects, so the interleavings of 10.7 run for real.
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { doneKeyHash, doneOccurrence, skipOccurrence } from './occurrences.ts';
import { ConflictError, ResourceReadOnlyError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  advanceDoseChain,
  createDoseSeries,
  listDoses,
  reseedDoseChain,
  type CreateDoseSeriesInput,
} from './doses.ts';
import {
  FAILED,
  OK,
  PET,
  RECORD_ID,
  SUB,
  cancelled,
  installDb,
  newDb,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

let db: Db;
type Item = Record<string, unknown>;

/** Applies the effects of the transactions the dose engine writes, after checking their conditions. */
function emulate(db: Db): void {
  const slotOf = (key: { SK: string }): { kind: 'series' | 'occ' | 'other'; id: string } => {
    if (key.SK.startsWith('RSER#')) return { kind: 'series', id: key.SK.slice(5) };
    if (key.SK.startsWith('OCC#')) {
      const [, sid, seq] = key.SK.split('#');
      return { kind: 'occ', id: `${sid}#${Number(seq)}` };
    }
    return { kind: 'other', id: key.SK };
  };
  const target = (key: { SK: string }): Item | undefined => {
    const t = slotOf(key);
    return t.kind === 'series'
      ? db.series[t.id]
      : t.kind === 'occ'
        ? db.occurrences[t.id]
        : undefined;
  };
  ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: Item[] }) => {
    const reasons = input.TransactItems.map((it) => {
      const op = (it.Update ?? it.Delete ?? it.Put ?? it.ConditionCheck) as Item;
      const current = it.Put ? undefined : target(op.Key as { SK: string });
      const values = (op.ExpressionAttributeValues ?? {}) as Item;
      let ok = true;
      if (it.Put) ok = target({ SK: (it.Put as { Item: { SK: string } }).Item.SK }) === undefined;
      else if (it.ConditionCheck) {
        const cond = String(op.ConditionExpression);
        if (cond.includes('attribute_exists(PK)')) ok = current?.state === 'pending';
      } else if ((op.Key as { SK: string }).SK === 'META') ok = true;
      else {
        if (current === undefined) ok = false;
        else {
          if (':k' in values && current.currentSeq !== values[':k']) ok = false;
          if (':sv' in values && current.version !== values[':sv']) ok = false;
          if (':v' in values && current.version !== values[':v']) ok = false;
          if (':pending' in values && current.state !== 'pending') ok = false;
          if (
            ':active' in values &&
            String(op.ConditionExpression).includes('#state = :active') &&
            current.state !== 'active'
          )
            ok = false;
        }
      }
      return ok ? OK : FAILED;
    });
    if (reasons.some((r) => r === FAILED)) throw cancelled(reasons);
    for (const it of input.TransactItems) {
      if (it.Put) {
        const item = (it.Put as { Item: Item }).Item;
        const t = slotOf(item as { SK: string });
        if (t.kind === 'series') db.series[t.id] = item;
        else if (t.kind === 'occ') db.occurrences[t.id] = item;
      } else if (it.Delete) {
        const t = slotOf((it.Delete as { Key: { SK: string } }).Key);
        if (t.kind === 'occ') delete db.occurrences[t.id];
      } else if (it.Update) {
        const u = it.Update as { Key: { SK: string }; ExpressionAttributeValues: Item };
        const t = slotOf(u.Key);
        const v = u.ExpressionAttributeValues;
        if (t.kind === 'series') {
          const s = db.series[t.id]!;
          if (':next' in v) s.currentSeq = v[':next'];
          if (':cs' in v) s.currentSeq = v[':cs'];
          if (':ended' in v) {
            s.state = 'ended';
            delete s.currentSeq;
            delete s.GSI1PK;
            delete s.GSI1SK;
          }
          s.version = ':snv' in v ? v[':snv'] : Number(s.version) + 1;
        } else if (t.kind === 'occ') {
          const o = db.occurrences[t.id]!;
          o.state = v[':to'];
          if (':co' in v) o.completedOn = v[':co'];
          if (':now' in v) o.completedAt = v[':now'];
          if (':dk' in v) o.doneKey = v[':dk'];
          if (':sr' in v) o.skipReason = v[':sr'];
          o.version = v[':nv'];
        }
      }
    }
    return {};
  });
  ddb.on(PutCommand).callsFake((input: { Item: Item; ConditionExpression?: string }) => {
    const sk = String(input.Item.SK);
    if (sk.startsWith('NE#')) {
      if (input.ConditionExpression !== undefined && db.entries.some((e) => e.SK === sk)) {
        throw Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });
      }
      db.entries = [...db.entries.filter((e) => e.SK !== sk), input.Item];
    } else if (sk.startsWith('OCC#')) {
      const t = slotOf({ SK: sk });
      if (db.occurrences[t.id] !== undefined) {
        throw Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });
      }
      db.occurrences[t.id] = input.Item;
    }
    return {};
  });
  ddb
    .on(BatchWriteCommand)
    .callsFake(
      (input: {
        RequestItems: Record<
          string,
          { PutRequest?: { Item: Item }; DeleteRequest?: { Key: { SK: string } } }[]
        >;
      }) => {
        for (const r of Object.values(input.RequestItems).flat()) {
          if (r.PutRequest) {
            const sk = String(r.PutRequest.Item.SK);
            db.entries = [...db.entries.filter((e) => e.SK !== sk), r.PutRequest.Item];
          } else if (r.DeleteRequest) {
            db.entries = db.entries.filter((e) => e.SK !== r.DeleteRequest!.Key.SK);
          }
        }
        return {};
      },
    );
}

beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main';
  ddb.reset();
  db = newDb();
  installDb(ddb, db);
  emulate(db);
});

const base: Omit<CreateDoseSeriesInput, 'now' | 'schedule' | 'start' | 'courseEnd' | 'key'> = {
  sub: SUB,
  petId: PET,
  recordId: RECORD_ID,
  title: 'Amoxicilline',
  dosageText: '1 comprimé',
  channels: ['inapp'],
};

const seriesId = (): string => Object.keys(db.series)[0]!;
const currentOcc = (): Item | undefined =>
  Object.values(db.occurrences).find((o) => o.state === 'pending');

/** Plays the sender: at the slot of the current entry, runs the chain step with a clock a few seconds later. */
async function sweepStep(): Promise<{ slot: string; outcome: string }> {
  const sid = seriesId();
  const series = db.series[sid]!;
  const seq = Number(series.currentSeq);
  const entry = db.entries.find((e) =>
    String(e.SK).endsWith(`#${String(seq).padStart(6, '0')}#L000`),
  )!;
  const at = new Date(`${String(entry.slot)}:00.000Z`.replace('::', ':'));
  const out = await advanceDoseChain({
    sub: SUB,
    petId: PET,
    seriesId: sid,
    seq,
    now: new Date(at.getTime() + 20_000),
  });
  return { slot: String(entry.slot), outcome: out.outcome };
}

async function runToEnd(): Promise<{ seq: number; due: string; slot: string }[]> {
  const played: { seq: number; due: string; slot: string }[] = [];
  for (let i = 0; i < 60 && db.series[seriesId()]!.state === 'active'; i += 1) {
    const occ = currentOcc()!;
    const step = await sweepStep();
    played.push({
      seq: Number(occ.seq),
      due: `${String(occ.dueDate)} ${String(occ.dueTime)}`,
      slot: step.slot,
    });
  }
  return played;
}

describe('[FR-071] [NFR-023] the chain across DST changes, midnight and weekdays', () => {
  it('[NFR-023] Europe/Paris 2027-03-28: 02:00, 02:30 and 03:00 are notified in increasing order, none lost', async () => {
    await createDoseSeries({
      ...base,
      key: 'k-spring-0123456789abcdef',
      schedule: { kind: 'times', times: ['02:00', '02:30', '03:00'] },
      start: '2027-03-28',
      courseEnd: '2027-03-28',
      now: new Date('2027-03-27T12:00:00.000Z'),
    });
    const played = await runToEnd();
    expect(played.map((p) => p.seq)).toEqual([1, 2, 3]);
    const slots = played.map((p) => p.slot);
    expect(slots).toEqual([...slots].sort());
    expect(new Set(slots).size).toBe(3);
    expect(db.series[seriesId()]).toMatchObject({ state: 'ended' });
    expect(db.series[seriesId()]!.currentSeq).toBeUndefined();
  });

  it('[NFR-023] Europe/Paris 2027-10-31: 02:00 and 02:30 happen twice and still chain in order', async () => {
    await createDoseSeries({
      ...base,
      key: 'k-autumn-0123456789abcdef',
      schedule: { kind: 'times', times: ['02:00', '02:30', '03:00'] },
      start: '2027-10-31',
      courseEnd: '2027-10-31',
      now: new Date('2027-10-30T12:00:00.000Z'),
    });
    const played = await runToEnd();
    expect(played.map((p) => p.seq)).toEqual([1, 2, 3]);
    const slots = played.map((p) => p.slot);
    expect(slots).toEqual([...slots].sort());
    expect(new Set(slots).size).toBe(3);
  });

  it('[FR-070] every 8 h from 22:00 crosses midnight on wall-clock times and ends on the last day', async () => {
    await createDoseSeries({
      ...base,
      key: 'k-8h-0123456789abcdef0123',
      schedule: { kind: 'every_hours', every: 8, firstTime: '22:00' },
      start: '2027-06-10',
      courseEnd: '2027-06-11',
      now: new Date('2027-06-10T08:00:00.000Z'),
    });
    const played = await runToEnd();
    expect(played.map((p) => p.due)).toEqual([
      '2027-06-10 22:00',
      '2027-06-11 06:00',
      '2027-06-11 14:00',
      '2027-06-11 22:00',
    ]);
  });

  it('[FR-070] weekdays starting mid-week skip the unlisted days', async () => {
    // 2027-06-09 is a Wednesday; Mondays and Wednesdays at 08:00, until Tuesday 2027-06-15
    await createDoseSeries({
      ...base,
      key: 'k-weekdays-0123456789abcde',
      schedule: { kind: 'weekdays', days: [1, 3], times: ['08:00'] },
      start: '2027-06-09',
      courseEnd: '2027-06-15',
      now: new Date('2027-06-08T08:00:00.000Z'),
    });
    const played = await runToEnd();
    expect(played.map((p) => p.due)).toEqual(['2027-06-09 08:00', '2027-06-14 08:00']);
  });

  it('[FR-071] natural end: after the last dose the series ends and leaves the active collection', async () => {
    await createDoseSeries({
      ...base,
      key: 'k-natural-0123456789abcdef',
      schedule: { kind: 'times', times: ['08:00'] },
      start: '2027-06-10',
      courseEnd: '2027-06-10',
      now: new Date('2027-06-09T12:00:00.000Z'),
    });
    expect((await sweepStep()).outcome).toBe('ended');
    const s = db.series[seriesId()]!;
    expect(s).toMatchObject({ state: 'ended' });
    expect(s.GSI1PK).toBeUndefined();
    expect(currentOcc()).toBeUndefined();
  });
});

describe('[FR-071] re-seed and a late sweep', () => {
  it('[FR-071] A4: a sweep that missed doses plans the first dose after now (no dropped entry)', async () => {
    await createDoseSeries({
      ...base,
      key: 'k-late-0123456789abcdef012',
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      start: '2027-06-10',
      courseEnd: '2027-06-20',
      now: new Date('2027-06-09T12:00:00.000Z'),
    });
    const now = new Date('2027-06-11T10:00:00.000Z'); // the 06-10 doses and 06-11 08:00 (06:00Z) were missed
    const out = await advanceDoseChain({ sub: SUB, petId: PET, seriesId: seriesId(), seq: 1, now });
    expect(out).toMatchObject({ outcome: 'advanced', nextSeq: 4 });
    const entry = db.entries.find((e) => String(e.SK).endsWith('#000004#L000'))!;
    expect(String(entry.slot) > '2027-06-11T10:00').toBe(true);
  });

  it('[FR-071] a stale chain (the step never ran) is re-seeded by the next course action', async () => {
    await createDoseSeries({
      ...base,
      key: 'k-stale-0123456789abcdef01',
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      start: '2027-06-10',
      courseEnd: '2027-06-20',
      now: new Date('2027-06-09T12:00:00.000Z'),
    });
    const out = await reseedDoseChain({
      sub: SUB,
      petId: PET,
      seriesId: seriesId(),
      now: new Date('2027-06-12T10:00:00.000Z'),
    });
    expect(out).toBe('reseeded');
    expect(db.series[seriesId()]!.currentSeq).toBe(6);
    expect(currentOcc()).toMatchObject({ seq: 6, dueDate: '2027-06-12', dueTime: '20:00' });
  });
});

describe('[FR-071] [NFR-034] a user marking races the chain (data-model 10.7)', () => {
  const now0 = new Date('2027-06-09T12:00:00.000Z');
  const course = (key: string) =>
    createDoseSeries({
      ...base,
      key,
      schedule: { kind: 'times', times: ['08:00', '20:00'] },
      start: '2027-06-10',
      courseEnd: '2027-06-20',
      now: now0,
    });
  const at = new Date('2027-06-10T06:00:30.000Z'); // 08:00 Paris, dose 1 is due

  it('[NFR-034] chain step first, then the user taps Given on dose 1: recorded once, as a past dose', async () => {
    await course('k-race1-0123456789abcdef0');
    const sid = seriesId();
    await advanceDoseChain({ sub: SUB, petId: PET, seriesId: sid, seq: 1, now: at });
    const out = await doneOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: sid, seq: 1 },
      idempotencyKey: 'tap-0123456789abcdef',
      now: new Date('2027-06-10T06:01:00.000Z'),
    });
    expect(out.replay).toBe(false);
    expect(out.result.occurrence).toMatchObject({
      seq: 1,
      state: 'done',
      completedOn: '2027-06-10',
    });
    expect(db.occurrences[`${sid}#1`]).toMatchObject({ state: 'done' });
    expect(db.series[sid]!.currentSeq).toBe(2);
  });

  it('[NFR-034] the user taps Given first, then the chain step for the same dose is a no-op', async () => {
    await course('k-race2-0123456789abcdef0');
    const sid = seriesId();
    await doneOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: sid, seq: 1 },
      idempotencyKey: 'tap-0123456789abcdef',
      now: new Date('2027-06-10T05:59:00.000Z'),
    });
    expect(db.series[sid]!.currentSeq).toBe(2);
    const step = await advanceDoseChain({ sub: SUB, petId: PET, seriesId: sid, seq: 1, now: at });
    expect(step.outcome).toBe('superseded');
    expect(db.series[sid]!.currentSeq).toBe(2);
  });

  it('[NFR-034] A7: a done whose transaction loses to the chain re-reads once and records the dose as a past dose', async () => {
    await course('k-race3-0123456789abcdef0');
    const sid = seriesId();
    const staleSeries = structuredClone(db.series[sid]!);
    const staleOcc = structuredClone(db.occurrences[`${sid}#1`]!);
    await advanceDoseChain({ sub: SUB, petId: PET, seriesId: sid, seq: 1, now: at });
    // the first read of the request still sees the chain before the step (the request loaded its context earlier)
    let staleSeriesServed = false;
    let staleOccServed = false;
    ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => {
      const { SK } = input.Key;
      if (SK === 'PROFILE') return { Item: db.profile };
      if (SK === 'META') return { Item: db.pet };
      if (SK.startsWith('RSER#')) {
        const item = staleSeriesServed ? db.series[sid] : staleSeries;
        staleSeriesServed = true;
        return { Item: item };
      }
      if (SK.startsWith('OCC#')) {
        const seq = Number(SK.split('#')[2]);
        if (seq === 1 && !staleOccServed) {
          staleOccServed = true;
          return { Item: staleOcc };
        }
        return { Item: db.occurrences[`${sid}#${seq}`] };
      }
      return {};
    });
    // the stale first pass is `lost` (series and occurrence moved); the second pass sees the fresh state
    const out = await doneOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: sid, seq: 1 },
      idempotencyKey: 'tap-0123456789abcdef',
      now: new Date('2027-06-10T06:01:00.000Z'),
    });
    expect(out.result.occurrence).toMatchObject({ seq: 1, state: 'done' });
    expect(db.occurrences[`${sid}#1`]).toMatchObject({
      state: 'done',
      doneKey: doneKeyHash(SUB, 'tap-0123456789abcdef'),
    });
  });

  it('[NFR-034] two devices mark the same dose: the same key replays, another key gets 409 with the stored dose', async () => {
    await course('k-race4-0123456789abcdef0');
    const sid = seriesId();
    await advanceDoseChain({ sub: SUB, petId: PET, seriesId: sid, seq: 1, now: at });
    const mark = (key: string) =>
      doneOccurrence({
        sub: SUB,
        ref: { petId: PET, seriesId: sid, seq: 1 },
        idempotencyKey: key,
        now: new Date('2027-06-10T06:01:00.000Z'),
      });
    const first = await mark('device-a-0123456789abc');
    expect(first.replay).toBe(false);
    const again = await mark('device-a-0123456789abc');
    expect(again.replay).toBe(true);
    await expect(mark('device-b-0123456789abc')).rejects.toBeInstanceOf(ConflictError);
  });

  it('[FR-071] a dose of a later day cannot be marked (dose_in_future), nor one of today after the current (dose_not_current)', async () => {
    await course('k-race5-0123456789abcdef0');
    const sid = seriesId();
    const same = new Date('2027-06-10T05:30:00.000Z'); // before 08:00 Paris: the current dose is still ahead
    // current dose = 1 (08:00); dose 2 (20:00) is later today; dose 3 is tomorrow
    await expect(
      doneOccurrence({
        sub: SUB,
        ref: { petId: PET, seriesId: sid, seq: 2 },
        idempotencyKey: 'tap-0123456789abcdef',
        now: same,
      }),
    ).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'dose_not_current' },
    });
    await expect(
      skipOccurrence({
        sub: SUB,
        ref: { petId: PET, seriesId: sid, seq: 3 },
        expectedVersion: 0,
        now: same,
      }),
    ).rejects.toMatchObject({ details: { reason: 'dose_in_future' } });
  });

  it('[FR-071] skipping the current dose moves the chain and lists it as skipped', async () => {
    await course('k-skip-0123456789abcdef012');
    const sid = seriesId();
    const out = await skipOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: sid, seq: 1 },
      expectedVersion: 1,
      body: { reason: 'refuse' },
      now: new Date('2027-06-10T05:00:00.000Z'),
    });
    expect(out.occurrence).toMatchObject({ state: 'skipped', skipReason: 'refuse' });
    expect(out.next).toMatchObject({ seq: 2 });
    expect(db.series[sid]!.currentSeq).toBe(2);
  });

  it('[FR-071] listDoses reads back the marked dose as given', async () => {
    await course('k-list-0123456789abcdef012');
    const sid = seriesId();
    await advanceDoseChain({ sub: SUB, petId: PET, seriesId: sid, seq: 1, now: at });
    await doneOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: sid, seq: 1 },
      idempotencyKey: 'tap-0123456789abcdef',
      now: new Date('2027-06-10T06:01:00.000Z'),
    });
    ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => {
      const { SK } = input.Key;
      if (SK === 'PROFILE') return { Item: db.profile };
      if (SK.startsWith('RSER#')) return { Item: db.series[sid] };
      return {};
    });
    ddb
      .on(QueryCommand, { IndexName: 'LSI1' })
      .callsFake(() => ({ Items: Object.values(db.occurrences) }));
    const list = await listDoses({
      sub: SUB,
      petId: PET,
      seriesId: sid,
      from: '2027-06-10',
      to: '2027-06-11',
      now: new Date('2027-06-10T07:00:00.000Z'),
    });
    expect(list.items.map((d) => [d.seq, d.state])).toEqual([
      [1, 'given'],
      [2, 'due'],
      [3, 'upcoming'],
      [4, 'upcoming'],
    ]);
  });
});
