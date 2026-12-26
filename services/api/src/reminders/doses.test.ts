// Tests of the dose engine [US-027] [FR-071] [FR-072] [FR-074] [NFR-034] (CL-08, CL-09; data-model 005-D to 005-L,
// T002 amendments A3 to A7). The DocumentClient is mocked over an in-memory view of the table (`installDb`).
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import type { DoseSchedule } from '@truffe-pet-health/shared/time/index';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  advanceDoseChain,
  buildDoseEntryItem,
  classifyDose,
  closeCurrentDose,
  createDoseSeries,
  doseDisplayState,
  endDoseSeries,
  listDoses,
  markPastDose,
  nextDoseSeq,
  replaceDoseSeries,
  reseedDoseChain,
  updateDoseSeries,
  dosePlanOf,
} from './doses.ts';
import {
  DOSE_SERIES,
  FAILED,
  NOW,
  OK,
  PET,
  RECORD_ID,
  SUB,
  cancelled,
  doseRef,
  installDb,
  makeDoseOcc,
  makeDoseSeries,
  newDb,
  seedDose,
  wire,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

let db: Db;
beforeEach(() => {
  process.env.MAIN_TABLE_NAME = 'main';
  ddb.reset();
  db = newDb();
  installDb(ddb, db);
});

const PROFILE = { timeZone: 'Europe/Paris', sendTime: '09:00' };
const tx = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const entryPuts = () =>
  ddb
    .commandCalls(PutCommand)
    .map((c) => c.args[0].input.Item!)
    .filter((i) => String(i.SK).startsWith('NE#'));
const plain = (item: unknown): Record<string, unknown> => item as Record<string, unknown>;
/** 19:00Z on 2026-12-24 is the 20:00 dose (Paris); 07:00Z on 2026-12-25 is the 08:00 dose. */
const AT_DOSE_10 = new Date('2026-12-24T19:00:10.000Z');

const createInput = {
  sub: SUB,
  petId: PET,
  recordId: RECORD_ID,
  key: 'record-key-0123456789abcdef',
  title: 'Amoxicilline',
  dosageText: '  1 comprimé matin et soir\n',
  schedule: { kind: 'times', times: ['08:00', '20:00'] } satisfies DoseSchedule as DoseSchedule,
  start: '2026-12-20',
  courseEnd: '2026-12-31',
  channels: ['inapp'],
  now: NOW,
};

describe('[FR-071] createDoseSeries (005-K)', () => {
  it('[FR-071] creates the series with the current dose and its single lead-0 entry', async () => {
    const out = await createDoseSeries(createInput);
    expect(out.replay).toBe(false);
    expect(out.series).toMatchObject({
      kind: 'dose',
      managedBy: 'record',
      sourceRecordId: RECORD_ID,
      repeatFrom: 'due',
      currentSeq: 10,
      state: 'active',
      courseStart: '2026-12-20',
      courseEnd: '2026-12-31',
    });
    // verbatim, never trimmed (D19)
    expect(out.series.dosageText).toBe('  1 comprimé matin et soir\n');
    expect(out.current).toMatchObject({
      seq: 10,
      dueDate: '2026-12-24',
      dueTime: '20:00',
      state: 'pending',
    });
    const items = tx()[0]!;
    expect(items).toHaveLength(3);
    expect(items[0]!.ConditionCheck).toBeDefined();
    expect(items[1]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(items[2]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    const entries = entryPuts();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      SK: `NE#${PET}#${out.seriesId}#000010#L000`,
      slot: '2026-12-24T19:00',
      localDate: '2026-12-24',
      localTime: '20:00',
      status: 'pending',
    });
    expect(entries[0]!.SK).not.toMatch(/#F00[17]$|#S001$/);
  });

  it('[FR-072] a dose entry carries the course channels', async () => {
    await createDoseSeries({ ...createInput, channels: ['inapp', 'email'] });
    expect([...(entryPuts()[0]!.channels as Set<string>)].sort()).toEqual(['email', 'inapp']);
  });

  it('[FR-071] a course entirely in the past is created `ended`, with no dose and no entry', async () => {
    const out = await createDoseSeries({
      ...createInput,
      start: '2026-12-01',
      courseEnd: '2026-12-10',
    });
    expect(out.series.state).toBe('ended');
    expect(out.series.currentSeq).toBeUndefined();
    expect(out.series.GSI1PK).toBeUndefined();
    expect(out.current).toBeNull();
    expect(tx()[0]).toHaveLength(2);
    expect(entryPuts()).toHaveLength(0);
  });

  it('[NFR-034] a retried create is a replay that heals the missing entry', async () => {
    const existing = makeDoseSeries({ SK: `RSER#${DOSE_SERIES}` });
    seedDoseWith(existing);
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, { ...FAILED, Item: wire({ ownerId: SUB, state: 'active' }) }]));
    const out = await createDoseSeries({ ...createInput, key: 'dose-key-0123456789abcdef' });
    expect(out.replay).toBe(true);
    expect(entryPuts()).toHaveLength(1);
  });

  it('[NFR-010] a pet that is not active answers pet_not_active when the series does not exist', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    await expect(createDoseSeries(createInput)).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'pet_not_active' },
    });
  });

  it('[NFR-010] a META check that fails for another owner is a 404', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: wire({ ownerId: 'someone-else', status: 'active' }) },
          OK,
          OK,
        ]),
      );
    await expect(createDoseSeries(createInput)).rejects.toBeInstanceOf(NotFoundError);
  });
});

function seedDoseWith(series: Record<string, unknown>): void {
  db.series[DOSE_SERIES] = series;
  db.occurrences[`${DOSE_SERIES}#10`] = makeDoseOcc(10, '2026-12-24', '20:00');
}

describe('[FR-071] advanceDoseChain (005-J)', () => {
  const input = { sub: SUB, petId: PET, seriesId: DOSE_SERIES, seq: 10 };

  it('[FR-071] moves to the next dose, deletes the old one and plans the next entry', async () => {
    seedDose(db);
    const out = await advanceDoseChain({ ...input, now: AT_DOSE_10 });
    expect(out).toEqual({ outcome: 'advanced', nextSeq: 11 });
    const [series, del, put] = tx()[0]!;
    expect(series!.Update!.ConditionExpression).toBe(
      'currentSeq = :k AND #state = :active AND ownerId = :sub',
    );
    expect(series!.Update!.ConditionExpression).not.toContain('version');
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({ ':k': 10, ':next': 11 });
    expect(del!.Delete!.ConditionExpression).toBe('#state = :pending');
    expect(plain(put!.Put!.Item)).toMatchObject({
      seq: 11,
      dueDate: '2026-12-25',
      dueTime: '08:00',
    });
    expect(entryPuts()[0]).toMatchObject({ slot: '2026-12-25T07:00', localDate: '2026-12-25' });
  });

  it('[FR-071] A4: a late sweep chooses the first dose after the current slot, never a dropped one', async () => {
    seedDose(db);
    // 08:30 Paris on 12-25: dose 11 (08:00) is already past, the next one is dose 12 (20:00)
    const late = new Date('2026-12-25T07:30:00.000Z');
    const out = await advanceDoseChain({ ...input, now: late });
    expect(out).toEqual({ outcome: 'advanced', nextSeq: 12 });
    const entry = entryPuts()[0]!;
    expect(String(entry.slot) > '2026-12-25T07:30').toBe(true);
    expect(entry.SK).toMatch(/#000012#L000$/);
  });

  it('[NFR-034] a series that already moved is a no-op (superseded)', async () => {
    seedDose(db, { currentSeq: 11 });
    expect(await advanceDoseChain({ ...input, now: AT_DOSE_10 })).toEqual({
      outcome: 'superseded',
    });
    expect(tx()).toHaveLength(0);
  });

  it('[NFR-034] a lost series condition is a no-op (the user or another run moved it)', async () => {
    seedDose(db);
    ddb.on(TransactWriteCommand).rejects(cancelled([FAILED, OK, OK]));
    expect(await advanceDoseChain({ ...input, now: AT_DOSE_10 })).toEqual({
      outcome: 'superseded',
    });
    expect(entryPuts()).toHaveLength(0);
  });

  it('[NFR-010] a series of another owner or an inactive one is a no-op', async () => {
    seedDose(db, { ownerId: 'someone-else' });
    expect(await advanceDoseChain({ ...input, now: AT_DOSE_10 })).toEqual({
      outcome: 'superseded',
    });
    seedDose(db, { state: 'cancelled' });
    expect(await advanceDoseChain({ ...input, now: AT_DOSE_10 })).toEqual({
      outcome: 'superseded',
    });
    expect(tx()).toHaveLength(0);
  });

  it('[FR-071] the series ends after the last dose (sparse GSI1 key removed, no entry)', async () => {
    const last = makeDoseSeries({ currentSeq: 24 });
    db.series[DOSE_SERIES] = last;
    db.occurrences[`${DOSE_SERIES}#24`] = makeDoseOcc(24, '2026-12-31', '20:00');
    const out = await advanceDoseChain({
      ...input,
      seq: 24,
      now: new Date('2026-12-31T19:00:10.000Z'),
    });
    expect(out).toEqual({ outcome: 'ended' });
    const [series, del] = tx()[0]!;
    expect(series!.Update!.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK');
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({ ':ended': 'ended' });
    expect(del!.Delete).toBeDefined();
    expect(tx()[0]).toHaveLength(2);
    expect(entryPuts()).toHaveLength(0);
  });

  it('[NFR-034] a missing stored dose is retried without the delete', async () => {
    seedDose(db);
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED, OK]))
      .resolves({});
    const out = await advanceDoseChain({ ...input, now: AT_DOSE_10 });
    expect(out.outcome).toBe('advanced');
    expect(tx()).toHaveLength(2);
    expect(tx()[1]!.map((i) => Object.keys(i)[0])).toEqual(['Update', 'Put']);
  });

  it('[NFR-034] an already stored pending next dose becomes a condition check', async () => {
    seedDose(db);
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([OK, OK, { ...FAILED, Item: wire({ ownerId: SUB, state: 'pending' }) }]),
      )
      .resolves({});
    await advanceDoseChain({ ...input, now: AT_DOSE_10 });
    expect(tx()[1]![2]!.ConditionCheck).toBeDefined();
  });

  it('[NFR-023] A3: 02:00, 02:30 and 03:00 on the Paris spring-forward night get three increasing send slots', async () => {
    const night = {
      doseSchedule: { kind: 'times', times: ['02:00', '02:30', '03:00'] },
      courseStart: '2027-03-28',
      courseEnd: '2027-03-28',
      anchorDate: '2027-03-28',
    };
    const slots: string[] = [];
    for (const [seq, at] of [
      [1, '2027-03-28T00:30:00.000Z'],
      [2, '2027-03-28T01:00:10.000Z'],
    ] as const) {
      ddb.resetHistory();
      db.series[DOSE_SERIES] = makeDoseSeries({ ...night, currentSeq: seq });
      db.occurrences[`${DOSE_SERIES}#${seq}`] = makeDoseOcc(seq, '2027-03-28', '02:00');
      const out = await advanceDoseChain({ ...input, seq, now: new Date(at) });
      expect(out).toEqual({ outcome: 'advanced', nextSeq: seq + 1 });
      slots.push(String(entryPuts()[0]!.slot));
    }
    expect(slots[0]! < slots[1]!).toBe(true);
    expect(slots).toEqual(['2027-03-28T01:30', '2027-03-28T01:35']);
    // the displayed time of the third dose is unchanged
    expect(entryPuts()[0]).toMatchObject({ localTime: '03:00' });
  });
});

describe('[FR-071] reseedDoseChain (005-L, A6)', () => {
  const input = { sub: SUB, petId: PET, seriesId: DOSE_SERIES };

  it('[FR-071] a stale chain moves to the first dose after now', async () => {
    seedDose(db);
    const out = await reseedDoseChain({ ...input, now: new Date('2026-12-26T09:00:00.000Z') });
    expect(out).toBe('reseeded');
    expect(tx()[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({ ':k': 10 });
    expect(entryPuts()[0]!.slot).toBe('2026-12-26T19:00');
  });

  it('[FR-071] a current dose still ahead is left alone (no read, no write)', async () => {
    seedDose(db);
    ddb.resetHistory();
    expect(await reseedDoseChain({ ...input, now: NOW })).toBe('current');
    expect(tx()).toHaveLength(0);
    expect(entryPuts()).toHaveLength(0);
  });

  it('[NFR-034] healCurrent writes back a missing occurrence and entry', async () => {
    db.series[DOSE_SERIES] = makeDoseSeries();
    expect(await reseedDoseChain({ ...input, now: NOW, healCurrent: true })).toBe('current');
    const puts = ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item!);
    expect(puts.some((i) => String(i.SK).startsWith('OCC#'))).toBe(true);
    expect(entryPuts()).toHaveLength(1);
  });

  it('[FR-074] an ended series is not re-activated by a re-seed', async () => {
    seedDose(db, { state: 'ended', currentSeq: undefined });
    expect(await reseedDoseChain({ ...input, now: NOW })).toBe('inactive');
    expect(tx()).toHaveLength(0);
  });

  it('[NFR-010] another owner is a 404', async () => {
    seedDose(db, { ownerId: 'someone-else' });
    await expect(reseedDoseChain({ ...input, now: NOW })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[NFR-034] a step lost to a concurrent run answers superseded', async () => {
    seedDose(db);
    ddb.on(TransactWriteCommand).rejects(cancelled([FAILED, OK, OK]));
    expect(await reseedDoseChain({ ...input, now: new Date('2026-12-26T09:00:00.000Z') })).toBe(
      'superseded',
    );
  });
});

describe('[FR-071] classifyDose and helpers', () => {
  const series = makeDoseSeries();
  it('[FR-071] separates the past, the current, today after the current and later days', () => {
    expect(classifyDose(series, 9, '2026-12-24')).toBe('past');
    expect(classifyDose(series, 10, '2026-12-24')).toBe('current');
    expect(classifyDose(series, 11, '2026-12-24')).toBe('future_day');
    expect(classifyDose(series, 11, '2026-12-25')).toBe('later_today');
    expect(classifyDose(series, 99, '2026-12-24')).toBe('missing');
    expect(classifyDose(series, 0, '2026-12-24')).toBe('missing');
  });

  it('[FR-071] an ended series (no current dose) has past doses only', () => {
    const ended = makeDoseSeries({ state: 'ended', currentSeq: undefined });
    expect(classifyDose(ended, 24, '2027-01-02')).toBe('past');
  });

  it('[FR-071] display states of CL-09', () => {
    expect(doseDisplayState({ state: 'done' }, '2026-12-24', '2026-12-24', 'active')).toBe('given');
    expect(doseDisplayState({ state: 'skipped' }, '2026-12-24', '2026-12-24', 'active')).toBe(
      'skipped',
    );
    expect(doseDisplayState(undefined, '2026-12-23', '2026-12-24', 'active')).toBe('not_recorded');
    expect(doseDisplayState(undefined, '2026-12-24', '2026-12-24', 'active')).toBe('due');
    expect(doseDisplayState(undefined, '2026-12-25', '2026-12-24', 'active')).toBe('upcoming');
    expect(doseDisplayState(undefined, '2026-12-25', '2026-12-24', 'cancelled')).toBe('cancelled');
  });

  it('[FR-071] nextDoseSeq honours minSeq and the course end', () => {
    const plan = dosePlanOf(series);
    expect(nextDoseSeq(plan, 'Europe/Paris', NOW)).toBe(10);
    expect(nextDoseSeq(plan, 'Europe/Paris', NOW, 11)).toBe(11);
    expect(nextDoseSeq(plan, 'Europe/Paris', new Date('2027-01-05T00:00:00.000Z'))).toBeNull();
  });

  it('[FR-071] no entry is built for a dose whose send slot is not after the current slot', () => {
    const item = buildDoseEntryItem({
      sub: SUB,
      series,
      seq: 10,
      profile: PROFILE,
      now: new Date('2026-12-24T19:00:00.000Z'),
    });
    expect(item).toBeNull();
  });
});

describe('[FR-071] markPastDose (005-H)', () => {
  const base = { sub: SUB, seq: 9, today: '2026-12-24', now: NOW };

  it('[FR-071] puts the past dose as done with completedOn, completedAt and the hashed key', async () => {
    const series = makeDoseSeries();
    const out = await markPastDose({ ...base, series, mode: 'done', doneKey: 'hash-key-abc' });
    expect(out.status).toBe('created');
    expect(out.occurrence).toMatchObject({
      seq: 9,
      state: 'done',
      completedOn: '2026-12-24',
      completedAt: NOW.toISOString(),
      doneKey: 'hash-key-abc',
      dueDate: '2026-12-24',
      dueTime: '08:00',
    });
    expect(String(out.occurrence.GSI1SK)).toMatch(/^AGD#H#2026-12-24#08:00#/);
    const items = tx()[0]!;
    expect(items[0]!.ConditionCheck).toBeDefined();
    expect(items[1]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('[FR-071] a skip stores its reason and no key', async () => {
    const out = await markPastDose({
      ...base,
      series: makeDoseSeries(),
      mode: 'skip',
      reason: 'vomi',
    });
    expect(out.occurrence).toMatchObject({ state: 'skipped', skipReason: 'vomi' });
    expect(out.occurrence.doneKey).toBeUndefined();
  });

  it('[NFR-034] the same key on a stored dose is a replay', async () => {
    const stored = { ownerId: SUB, state: 'done', doneKey: 'hash-key-abc', seq: 9 };
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, { ...FAILED, Item: wire(stored) }]));
    const out = await markPastDose({
      ...base,
      series: makeDoseSeries(),
      mode: 'done',
      doneKey: 'hash-key-abc',
    });
    expect(out.status).toBe('replay');
  });

  it('[NFR-034] another key on a stored dose is a conflict with the stored dose', async () => {
    const stored = { ownerId: SUB, state: 'done', doneKey: 'other', seq: 9 };
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, { ...FAILED, Item: wire(stored) }]));
    const out = await markPastDose({
      ...base,
      series: makeDoseSeries(),
      mode: 'done',
      doneKey: 'hash-key-abc',
    });
    expect(out.status).toBe('conflict');
    expect(out.occurrence.doneKey).toBe('other');
  });

  it('[NFR-010] a META check on a pet that is not active answers pet_not_active', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([{ ...FAILED, Item: wire({ ownerId: SUB, status: 'deceased' }) }, OK]));
    await expect(
      markPastDose({ ...base, series: makeDoseSeries(), mode: 'done', doneKey: 'k' }),
    ).rejects.toMatchObject({ details: { reason: 'pet_not_active' } });
  });
});

describe('[FR-071] closeCurrentDose (005-I)', () => {
  const series = () => makeDoseSeries();
  const occ = () => makeDoseOcc(10, '2026-12-24', '20:00');
  const base = { sub: SUB, today: '2026-12-24', now: NOW, profile: PROFILE };

  it('[FR-071] closes the current dose and puts the next one by time', async () => {
    const out = await closeCurrentDose({
      ...base,
      series: series(),
      occurrence: occ(),
      mode: 'done',
      doneKey: 'hk',
    });
    expect(out.status).toBe('closed');
    if (out.status !== 'closed') return;
    expect(out.occurrence).toMatchObject({
      state: 'done',
      completedOn: '2026-12-24',
      completedAt: NOW.toISOString(),
    });
    expect(out.series.currentSeq).toBe(11);
    expect(out.next).toMatchObject({ seq: 11, dueDate: '2026-12-25', dueTime: '08:00' });
    const items = tx()[0]!;
    expect(items).toHaveLength(4);
    expect(items[0]!.Update!.ConditionExpression).toBe('#state = :pending AND #version = :v');
    expect(items[1]!.Update!.ConditionExpression).toContain('currentSeq = :k');
    const batched = ddb
      .commandCalls(BatchWriteCommand)
      .flatMap((c) => c.args[0].input.RequestItems!.main!)
      .map((r) => r.PutRequest?.Item)
      .filter((i) => i !== undefined);
    expect(batched.some((e) => String(e.SK).endsWith('#000011#L000'))).toBe(true);
  });

  it('[FR-071] A4: a stale chain picks the first dose after now, not k + 1', async () => {
    const later = new Date('2026-12-26T09:00:00.000Z');
    const out = await closeCurrentDose({
      ...base,
      now: later,
      today: '2026-12-26',
      series: series(),
      occurrence: occ(),
      mode: 'skip',
      reason: 'x',
    });
    if (out.status !== 'closed') throw new Error('not closed');
    expect(out.series.currentSeq).toBe(14);
    expect(out.occurrence).toMatchObject({ state: 'skipped', skipReason: 'x' });
  });

  it('[FR-071] the last dose ends the series', async () => {
    const lastSeries = makeDoseSeries({ currentSeq: 24 });
    const out = await closeCurrentDose({
      ...base,
      now: new Date('2026-12-31T18:00:00.000Z'),
      today: '2026-12-31',
      series: lastSeries,
      occurrence: makeDoseOcc(24, '2026-12-31', '20:00'),
      mode: 'done',
      doneKey: 'hk',
    });
    if (out.status !== 'closed') throw new Error('not closed');
    expect(out.series.state).toBe('ended');
    expect(out.next).toBeNull();
    expect(tx()[0]).toHaveLength(3);
  });

  it('[NFR-034] A7: a lost occurrence or series condition answers `lost` (the caller re-reads once)', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, FAILED, OK, OK]));
    const lostSeries = await closeCurrentDose({
      ...base,
      series: series(),
      occurrence: occ(),
      mode: 'done',
      doneKey: 'hk',
    });
    expect(lostSeries.status).toBe('lost');
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: wire({ ownerId: SUB, state: 'pending', seq: 10 }) },
          OK,
          OK,
          OK,
        ]),
      );
    const lostOcc = await closeCurrentDose({
      ...base,
      series: series(),
      occurrence: occ(),
      mode: 'done',
      doneKey: 'hk',
    });
    expect(lostOcc).toMatchObject({ status: 'lost', occurrence: { state: 'pending' } });
  });

  it('[NFR-034] the same key on a dose already done is a replay', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: wire({ ownerId: SUB, state: 'done', doneKey: 'hk', seq: 10 }) },
          OK,
          OK,
          OK,
        ]),
      );
    const out = await closeCurrentDose({
      ...base,
      series: series(),
      occurrence: occ(),
      mode: 'done',
      doneKey: 'hk',
    });
    expect(out.status).toBe('replay');
  });
});

describe('[FR-074] course edits (005-D, A5)', () => {
  const ctx = { sub: SUB, petId: PET, seriesId: DOSE_SERIES, recordId: RECORD_ID, now: NOW };
  const recordItem = {
    Update: {
      TableName: 'main',
      Key: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` },
      UpdateExpression: 'SET #version = :nv',
      ConditionExpression: '#version = :v',
      ExpressionAttributeNames: { '#version': 'version' },
      ExpressionAttributeValues: { ':nv': 2, ':v': 1 },
    },
  };

  it('[FR-074] a snapshot edit puts the record first and conditions the series on sourceRecordId only', async () => {
    seedDose(db);
    const out = await updateDoseSeries({
      ...ctx,
      recordItems: [recordItem],
      patch: { dosageText: '2 comprimés', title: 'Amoxicilline 500' },
    });
    expect(out.status).toBe('committed');
    const items = tx()[0]!;
    expect(items[0]).toBe(recordItem);
    const u = items[1]!.Update!;
    expect(u.ConditionExpression).toBe('sourceRecordId = :rid AND ownerId = :sub');
    expect(u.ConditionExpression).not.toMatch(/version/i);
    expect(u.UpdateExpression).toContain('#dosageText = :dosage');
    expect(u.ExpressionAttributeValues).toMatchObject({
      ':dosage': '2 comprimés',
      ':rid': RECORD_ID,
    });
  });

  it('[FR-074] a chain step during the edit: one re-read and retry, then committed', async () => {
    seedDose(db);
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, FAILED]))
      .resolves({});
    const out = await updateDoseSeries({
      ...ctx,
      recordItems: [recordItem],
      patch: { dosageText: 'x' },
    });
    expect(out.status).toBe('committed');
    expect(tx()).toHaveLength(2);
  });

  it('[FR-074] a second series loss answers series_lost (409 with the current record)', async () => {
    seedDose(db);
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, FAILED]));
    const out = await updateDoseSeries({
      ...ctx,
      recordItems: [recordItem],
      patch: { dosageText: 'x' },
    });
    expect(out.status).toBe('series_lost');
    expect(tx()).toHaveLength(2);
  });

  it('[FR-213] a record condition failure is returned, never retried', async () => {
    seedDose(db);
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([{ ...FAILED, Item: wire({ version: 5 }) }, OK]));
    const out = await updateDoseSeries({
      ...ctx,
      recordItems: [recordItem],
      patch: { dosageText: 'x' },
    });
    expect(out.status).toBe('record_failed');
    if (out.status === 'record_failed') expect(out.reasons[0]!.item).toMatchObject({ version: 5 });
    expect(tx()).toHaveLength(1);
  });

  it('[FR-074] changing the channels rewrites the entry of the current dose', async () => {
    seedDose(db);
    await updateDoseSeries({ ...ctx, patch: { channels: ['inapp', 'email'] } });
    expect(ddb.commandCalls(BatchWriteCommand).length).toBeGreaterThan(0);
  });

  it('[FR-074] A5: a stop before the current dose ends the series and deletes that dose (currentSeq condition)', async () => {
    seedDose(db);
    const out = await endDoseSeries({ ...ctx, stoppedOn: '2026-12-23' });
    expect(out.status).toBe('committed');
    if (out.status === 'committed') expect(out.series.state).toBe('ended');
    const [series, del] = tx()[0]!;
    expect(series!.Update!.ConditionExpression).toBe(
      'sourceRecordId = :rid AND ownerId = :sub AND #state = :active AND currentSeq = :k',
    );
    expect(series!.Update!.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK');
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({
      ':k': 10,
      ':ended': 'ended',
    });
    expect(del!.Delete!.Key).toMatchObject({ SK: `OCC#${DOSE_SERIES}#000010` });
  });

  it('[FR-074] a stop on or after the current dose only moves courseEnd', async () => {
    seedDose(db);
    await endDoseSeries({ ...ctx, stoppedOn: '2026-12-24' });
    const items = tx()[0]!;
    expect(items).toHaveLength(1);
    expect(items[0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':courseEnd': '2026-12-24',
    });
  });

  it('[FR-074] shortening `end` never re-activates, and a cancelled series is untouched', async () => {
    seedDose(db, { state: 'cancelled' });
    const out = await updateDoseSeries({ ...ctx, patch: { courseEnd: '2026-12-26' } });
    expect(out.status).toBe('committed');
    expect(tx()).toHaveLength(0);
  });

  it('[FR-074] A6: extending `end` of an ended series re-activates it with the next dose in the same transaction', async () => {
    db.series[DOSE_SERIES] = makeDoseSeries({
      state: 'ended',
      currentSeq: undefined,
      courseEnd: '2026-12-24',
    });
    const out = await updateDoseSeries({
      ...ctx,
      patch: { courseEnd: '2026-12-31' },
      reactivate: true,
    });
    expect(out.status).toBe('committed');
    if (out.status === 'committed')
      expect(out.series).toMatchObject({ state: 'active', currentSeq: 10 });
    const [series, put] = tx()[0]!;
    expect(series!.Update!.ConditionExpression).toBe(
      '#state = :ended AND sourceRecordId = :rid AND ownerId = :sub',
    );
    expect(series!.Update!.UpdateExpression).toContain('#state = :active');
    expect(series!.Update!.UpdateExpression).toContain('#currentSeq = :next');
    expect(series!.Update!.UpdateExpression).toContain('GSI1PK = :g1pk');
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({
      ':next': 10,
      ':courseEnd': '2026-12-31',
      ':g1pk': `USER#${SUB}`,
    });
    expect(put!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(entryPuts()).toHaveLength(1);
  });

  it('[FR-074] A6: a stopped course is never re-activated (reactivate false)', async () => {
    db.series[DOSE_SERIES] = makeDoseSeries({
      state: 'ended',
      currentSeq: undefined,
      courseEnd: '2026-12-24',
    });
    await updateDoseSeries({ ...ctx, patch: { courseEnd: '2026-12-31' }, reactivate: false });
    const [series] = tx()[0]!;
    expect(series!.Update!.UpdateExpression).not.toContain('#state = :active');
    expect(tx()[0]).toHaveLength(1);
  });

  it('[FR-074] A6: extending an ended series with no dose left only moves courseEnd', async () => {
    db.series[DOSE_SERIES] = makeDoseSeries({
      state: 'ended',
      currentSeq: undefined,
      courseEnd: '2026-12-24',
    });
    await updateDoseSeries({
      ...ctx,
      now: new Date('2027-02-01T00:00:00.000Z'),
      patch: { courseEnd: '2026-12-31' },
      reactivate: true,
    });
    expect(tx()[0]).toHaveLength(1);
    expect(entryPuts()).toHaveLength(0);
  });
});

describe('[FR-070] replaceDoseSeries', () => {
  const ctx = {
    sub: SUB,
    petId: PET,
    seriesId: DOSE_SERIES,
    recordId: RECORD_ID,
    now: NOW,
    schedule: { kind: 'times', times: ['09:00', '21:00'] } satisfies DoseSchedule as DoseSchedule,
    start: '2026-12-20',
    courseEnd: '2026-12-31' as string | null,
  };

  it('[FR-070] replaces the current dose (same seq: an update of the stored dose)', async () => {
    seedDose(db);
    const out = await replaceDoseSeries(ctx);
    expect(out.status).toBe('committed');
    const [series, occ] = tx()[0]!;
    expect(series!.Update!.ConditionExpression).toContain('currentSeq = :k');
    expect(series!.Update!.ConditionExpression).not.toMatch(/version/i);
    expect(occ!.Update!.ExpressionAttributeValues).toMatchObject({ ':dt': '21:00' });
  });

  it('[FR-070] a schedule that moves the current seq deletes the old dose and puts the new one', async () => {
    seedDose(db);
    await replaceDoseSeries({ ...ctx, schedule: { kind: 'times', times: ['08:00'] } });
    const items = tx()[0]!;
    expect(items.map((i) => Object.keys(i)[0])).toEqual(['Update', 'Delete', 'Put']);
  });

  it('[FR-074] refused while a dose is recorded (course_has_recorded_doses)', async () => {
    seedDose(db);
    db.occurrences[`${DOSE_SERIES}#9`] = makeDoseOcc(9, '2026-12-24', '08:00', { state: 'done' });
    await expect(replaceDoseSeries(ctx)).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'course_has_recorded_doses' },
    });
    expect(tx()).toHaveLength(0);
  });
});

describe('[FR-071] listDoses (AP-15)', () => {
  it('[FR-071] stored doses replace projected ones, with the display states of CL-09', async () => {
    seedDose(db);
    const given = makeDoseOcc(9, '2026-12-24', '08:00', {
      state: 'done',
      completedAt: '2026-12-24T07:14:00.000Z',
      version: 2,
    });
    ddb
      .on(QueryCommand, { IndexName: 'LSI1' })
      .resolves({ Items: [given, makeDoseOcc(10, '2026-12-24', '20:00')] });
    const out = await listDoses({
      sub: SUB,
      petId: PET,
      seriesId: DOSE_SERIES,
      from: '2026-12-23',
      to: '2026-12-25',
      now: NOW,
    });
    expect(out.today).toBe('2026-12-24');
    expect(out.items.map((d) => [d.seq, d.state, d.projected])).toEqual([
      [7, 'not_recorded', true],
      [8, 'not_recorded', true],
      [9, 'given', false],
      [10, 'due', false],
      [11, 'upcoming', true],
      [12, 'upcoming', true],
    ]);
    expect(out.items[2]).toMatchObject({ completedAt: '2026-12-24T07:14:00.000Z', version: 2 });
    expect(out.items[3]).toMatchObject({ current: true });
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.ConsistentRead).toBe(true);
    expect(q.IndexName).toBe('LSI1');
  });

  it('[NFR-010] a series of another owner is a 404', async () => {
    seedDose(db, { ownerId: 'someone-else' });
    await expect(
      listDoses({
        sub: SUB,
        petId: PET,
        seriesId: DOSE_SERIES,
        from: '2026-12-23',
        to: '2026-12-25',
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('[NFR-023] dose refs', () => {
  it('[NFR-023] the chain addresses doses by deterministic keys', () => {
    expect(doseRef(10)).toEqual({ petId: PET, seriesId: DOSE_SERIES, seq: 10 });
  });
});
