// Tests of the occurrence reads, done and skip [US-032] [US-034] [US-035] [FR-086] [FR-091] [FR-093] [FR-095]
// [NFR-023] [NFR-034] (CL-04, CL-06, CL-08; data-model AP-19, section 4).
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  appointmentCloseItems,
  appointmentRescheduleItems,
  doneKeyHash,
  doneOccurrence,
  getOccurrence,
  loadAppointment,
  settleAppointmentEntries,
  skipOccurrence,
  type DoneOutcome,
} from './occurrences.ts';
import {
  DOSE_SERIES,
  FAILED,
  NOW,
  OK,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SERIES,
  SUB,
  doseOccId,
  doseRef,
  makeDoseOcc,
  makeDoseSeries,
  seedDose,
  cancelled,
  conditionFailed,
  installDb,
  makeOcc,
  makeSeries,
  newDb,
  occId,
  ref,
  seed,
  wire,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const KEY = 'done-key-0123456789ab';
let db: Db;

const tx = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const done = (seq = 1, extra: { key?: string; completedOn?: string } = {}) =>
  doneOccurrence({
    sub: SUB,
    ref: ref(seq),
    idempotencyKey: extra.key ?? KEY,
    completedOn: extra.completedOn ?? '2026-12-03',
    now: NOW,
  });
const batchPuts = () =>
  ddb
    .commandCalls(BatchWriteCommand)
    .flatMap((c) => c.args[0].input.RequestItems!.main!)
    .filter((r) => r.PutRequest !== undefined)
    .map((r) => (r.PutRequest!.Item as { SK: string }).SK);
const batchDeletes = () =>
  ddb
    .commandCalls(BatchWriteCommand)
    .flatMap((c) => c.args[0].input.RequestItems!.main!)
    .filter((r) => r.DeleteRequest !== undefined)
    .map((r) => (r.DeleteRequest!.Key as { SK: string }).SK);

const occWire = (seq: number, over: Record<string, unknown> = {}) =>
  wire({
    ownerId: SUB,
    petId: PET,
    seriesId: SERIES,
    seq,
    title: 'Vermifuge',
    category: 'antiparasitic',
    dueDate: '2026-12-01',
    state: 'pending',
    version: 1,
    ...over,
  });

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newDb();
  installDb(ddb, db);
  seed(db, makeSeries(), makeOcc(1));
});

describe('getOccurrence (004-B)', () => {
  it('[FR-086] a stored current occurrence offers done and snooze, and its ETag is its version', async () => {
    const detail = await getOccurrence(SUB, ref(1), NOW);
    expect(detail).toMatchObject({
      current: true,
      etagVersion: 1,
      occurrence: { occurrenceId: occId(1), state: 'overdue', projected: false },
      series: { seriesId: SERIES },
    });
    expect(detail.actions).toContain('done');
  });

  it('[FR-083] [CL-04] a projected occurrence is derived from the schedule and uses the series version as ETag', async () => {
    const detail = await getOccurrence(SUB, ref(3), NOW);
    expect(detail).toMatchObject({
      current: false,
      etagVersion: 1,
      occurrence: { projected: true, seq: 3, dueDate: '2027-06-01', version: 0 },
    });
    expect(detail.actions).not.toContain('done');
  });

  it('[FR-091] a seq beyond the end rule or on an ended series is 404', async () => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'after', count: 2 } },
    });
    await expect(getOccurrence(SUB, ref(3), NOW)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getOccurrence(SUB, ref(2), NOW)).resolves.toBeDefined();
    db.series[SERIES] = makeSeries({ state: 'ended' });
    await expect(getOccurrence(SUB, ref(2), NOW)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[NFR-010] a foreign pet, a foreign series or a missing series is 404', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    await expect(getOccurrence(SUB, ref(1), NOW)).rejects.toBeInstanceOf(NotFoundError);
    db.pet = { ...db.pet, ownerId: SUB };
    db.series[SERIES] = makeSeries({ ownerId: OTHER_SUB });
    await expect(getOccurrence(SUB, ref(1), NOW)).rejects.toBeInstanceOf(NotFoundError);
    delete db.series[SERIES];
    await expect(getOccurrence(SUB, ref(1), NOW)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-054] an archived pet stays readable but offers no write action', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    const detail = await getOccurrence(SUB, ref(1), NOW);
    expect(detail.actions).toEqual([]);
  });

  it('[FR-086] "Open record" only with a source record', async () => {
    db.series[SERIES] = makeSeries({ sourceRecordId: PET });
    expect((await getOccurrence(SUB, ref(1), NOW)).actions).toContain('open_record');
  });
});

describe('doneOccurrence (AP-19, CL-06)', () => {
  it('[FR-093] [US-034] closes the occurrence, puts the next one and re-anchors the series on the completion date', async () => {
    const out = await done();
    const [items] = tx();
    expect(items).toHaveLength(4);
    const [occ, series, meta, next] = items!;
    expect(occ!.Update).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `OCC#${SERIES}#000001` },
      ConditionExpression: '#state = :pending AND #version = :v',
    });
    expect(occ!.Update!.ExpressionAttributeValues).toMatchObject({
      ':to': 'done',
      ':co': '2026-12-03',
      ':agenda': `AGD#H#2026-12-01#--:--#${PET}#${SERIES}#000001`,
      ':nv': 2,
      ':v': 1,
    });
    expect(series!.Update).toMatchObject({
      ConditionExpression: '#version = :v AND ownerId = :sub',
    });
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({
      ':cs': 2,
      ':ad': '2026-12-03',
      ':as': 1,
      ':nv': 2,
      ':v': 1,
    });
    expect(meta!.ConditionCheck).toMatchObject({ Key: { PK: `PET#${PET}`, SK: 'META' } });
    expect(next!.Put!.Item).toMatchObject({
      SK: `OCC#${SERIES}#000002`,
      dueDate: '2027-03-03',
      state: 'pending',
      GSI1SK: `AGD#P#2027-03-03#--:--#${PET}#${SERIES}#000002`,
    });
    expect(next!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(out.replay).toBe(false);
    expect(out.etagVersion).toBe(2);
    expect(out.result).toMatchObject({
      occurrence: { state: 'done', completedOn: '2026-12-03' },
      next: { seq: 2, dueDate: '2027-03-03' },
      series: { version: 2 },
      recordPrefill: { category: 'antiparasitic', date: '2026-12-03', reminderSeriesId: SERIES },
    });
  });

  it('[NFR-034] stores a hash of the Idempotency-Key, never the key itself', async () => {
    await done();
    const values = tx()[0]![0]!.Update!.ExpressionAttributeValues!;
    expect(values[':dk']).toBe(doneKeyHash(SUB, KEY));
    expect(String(values[':dk'])).toHaveLength(22);
    expect(JSON.stringify(ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input)).not.toContain(
      KEY,
    );
  });

  it('[FR-101] rewrites the entries: the closed occurrence loses its pending ones, the next gets its plan', async () => {
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000001#F001` }];
    await done();
    expect(batchDeletes()).toEqual([`NE#${PET}#${SERIES}#000001#F001`]);
    // Leads 7 and 1, F001 and F007 of 2027-03-03 (Paris 09:00).
    expect(batchPuts().map((sk) => sk.split('#').slice(-2).join('#'))).toEqual([
      '000002#L007',
      '000002#L001',
      '000002#F001',
      '000002#F007',
    ]);
  });

  it('[FR-093] "repeat from the due date" keeps the schedule anchor (CL-06)', async () => {
    db.series[SERIES] = makeSeries({ repeatFrom: 'due' });
    const out = await done();
    expect(tx()[0]![1]!.Update!.ExpressionAttributeValues).not.toHaveProperty(':ad');
    expect(out.result.next).toMatchObject({ seq: 2, dueDate: '2027-03-01' });
  });

  it('[FR-091] [NFR-023] the 31st: due-date repeat gives 02-28 then 03-31, completion repeat restarts from the day done', async () => {
    const monthly = { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } };
    db.series[SERIES] = makeSeries({
      anchorDate: '2027-01-31',
      recurrence: monthly,
      repeatFrom: 'due',
      currentSeq: 2,
    });
    db.occurrences[`${SERIES}#2`] = makeOcc(2, { dueDate: '2027-02-28' });
    const out = await done(2, { completedOn: '2026-12-03' });
    expect(out.result.next).toMatchObject({ seq: 3, dueDate: '2027-03-31' });

    ddb.reset();
    installDb(ddb, db);
    db.series[SERIES] = makeSeries({
      anchorDate: '2027-01-31',
      recurrence: monthly,
      repeatFrom: 'completion',
      currentSeq: 2,
    });
    const out2 = await done(2, { completedOn: '2026-12-24' });
    expect(out2.result.next).toMatchObject({ seq: 3, dueDate: '2027-01-24' });
  });

  it('[FR-091] [US-033] the last occurrence ends the series: no next item, GSI1 key removed', async () => {
    db.series[SERIES] = makeSeries({ recurrence: { type: 'none' } });
    const out = await done();
    const [items] = tx();
    expect(items).toHaveLength(3);
    expect(items![1]!.Update!.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK');
    expect(items![1]!.Update!.ExpressionAttributeValues).toMatchObject({ ':ended': 'ended' });
    expect(out.result.next).toBeNull();
    expect(out.result.series.state).toBe('ended');
  });

  it('[FR-091] "ends after 3": the third completion ends the series', async () => {
    db.series[SERIES] = makeSeries({
      recurrence: { type: 'every', every: 1, unit: 'month', ends: { type: 'after', count: 3 } },
      currentSeq: 3,
    });
    db.occurrences[`${SERIES}#3`] = makeOcc(3);
    await expect(done(3)).resolves.toMatchObject({ result: { next: null } });
  });

  it('[FR-093] a recipe without a record category has no prefill', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { category: 'weight' });
    expect((await done()).result.recordPrefill).toBeNull();
  });

  it('[NFR-034] the same key again is a replay: no transaction, same next occurrence', async () => {
    const closed = makeOcc(1, {
      state: 'done',
      completedOn: '2026-12-03',
      doneKey: doneKeyHash(SUB, KEY),
      version: 2,
    });
    db.series[SERIES] = makeSeries({ currentSeq: 2, anchorDate: '2026-12-03', version: 2 });
    db.occurrences[`${SERIES}#1`] = closed;
    db.occurrences[`${SERIES}#2`] = makeOcc(2, { dueDate: '2027-03-03' });
    const out = await done();
    expect(out.replay).toBe(true);
    expect(out.result.next).toMatchObject({ seq: 2, dueDate: '2027-03-03' });
    expect(out.result.occurrence.state).toBe('done');
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(batchPuts().length).toBeGreaterThan(0); // the entries of the next occurrence are rewritten
  });

  it('[NFR-034] another key on a done occurrence is 409 VERSION_CONFLICT with the occurrence', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, {
      state: 'done',
      doneKey: doneKeyHash(SUB, 'other-key-0123456789'),
      version: 2,
    });
    await expect(done()).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { state: 'done', seq: 1 } },
    });
  });

  it('[NFR-034] two devices with two keys: the loser of the transaction gets 409 with the closed occurrence', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: occWire(1, { state: 'done', doneKey: 'someoneelse', version: 2 }) },
          OK,
          OK,
          OK,
        ]),
      );
    await expect(done()).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { state: 'done' } },
    });
  });

  it('[NFR-034] a double tap that loses the race with the same key is a replay', async () => {
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        {
          ...FAILED,
          Item: occWire(1, { state: 'done', doneKey: doneKeyHash(SUB, KEY), version: 2 }),
        },
        OK,
        OK,
        OK,
      ]),
    );
    const out = await done();
    expect(out.replay).toBe(true);
    expect(out.etagVersion).toBe(2);
  });

  it('[NFR-034] a series version conflict is 409 with the current series', async () => {
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        OK,
        {
          ...FAILED,
          Item: wire({
            ownerId: SUB,
            petId: PET,
            SK: `RSER#${SERIES}`,
            title: 'x',
            category: 'other',
            anchorDate: '2026-12-01',
            repeatFrom: 'due',
            state: 'active',
            version: 5,
            createdAt: 'a',
            updatedAt: 'b',
          }),
        },
        OK,
        OK,
      ]),
    );
    await expect(done()).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 5 } },
    });
  });

  it('[FR-054] an archived pet refuses done, through the pre-check and through the META condition', async () => {
    db.pet = { ...db.pet!, status: 'rehomed' };
    await expect(done()).rejects.toBeInstanceOf(ResourceReadOnlyError);
    db.pet = { ...db.pet, status: 'active' };
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([OK, OK, { ...FAILED, Item: wire({ ownerId: SUB, status: 'deceased' }) }, OK]),
      );
    await expect(done()).rejects.toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          OK,
          OK,
          { ...FAILED, Item: wire({ ownerId: OTHER_SUB, status: 'active' }) },
          OK,
        ]),
      );
    await expect(done()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[CL-06] only the current occurrence: a projected or later seq is 409 occurrence_not_current', async () => {
    await expect(done(2)).rejects.toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'occurrence_not_current' },
    });
    db.occurrences[`${SERIES}#4`] = makeOcc(4);
    await expect(done(4)).rejects.toMatchObject({ details: { reason: 'occurrence_not_current' } });
  });

  it('[CL-06] a skipped occurrence is 409 occurrence_closed', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'skipped' });
    await expect(done()).rejects.toMatchObject({ details: { reason: 'occurrence_closed' } });
  });

  it('[CL-06] completedOn after today is date_in_future and before 2000 is out_of_range', async () => {
    await expect(done(1, { completedOn: '2026-12-25' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: ['body', 'completedOn'], code: 'date_in_future' }] },
    });
    await expect(done(1, { completedOn: '1999-12-31' })).rejects.toMatchObject({
      details: { issues: [{ code: 'out_of_range' }] },
    });
  });

  it('[CL-06] completedOn defaults to today in the owner zone', async () => {
    await doneOccurrence({ sub: SUB, ref: ref(1), idempotencyKey: KEY, now: NOW });
    expect(tx()[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({ ':co': '2026-12-24' });
  });

  it('[CL-04] an override already holding the next seq is kept: the Put becomes a ConditionCheck', async () => {
    db.occurrences[`${SERIES}#2`] = makeOcc(2, { dueDate: '2027-04-10' });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([OK, OK, OK, { ...FAILED, Item: occWire(2, { dueDate: '2027-04-10' }) }]),
      )
      .resolves({});
    const out = await done();
    const [first, second] = tx();
    expect(first![3]!.Put).toBeDefined();
    expect(second![3]!.ConditionCheck).toMatchObject({
      Key: { SK: `OCC#${SERIES}#000002` },
      ConditionExpression: 'attribute_exists(PK) AND #state = :pending',
    });
    expect(out.result.next).toMatchObject({ seq: 2, dueDate: '2027-04-10' });
    expect(second![1]!.Update!.ExpressionAttributeValues).toMatchObject({ ':cs': 2 });
  });

  it('[CL-04] a next seq that was skipped while projected is passed over', async () => {
    db.occurrences[`${SERIES}#2`] = makeOcc(2, { state: 'skipped' });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, OK, OK, { ...FAILED, Item: occWire(2, { state: 'skipped' }) }]))
      .resolves({});
    const out = await done();
    expect(tx()[1]![3]!.Put!.Item).toMatchObject({
      SK: `OCC#${SERIES}#000003`,
      dueDate: '2027-06-03',
    });
    expect(out.result.next).toMatchObject({ seq: 3 });
  });

  it('[NFR-010] a series of another owner is 404 and writes nothing', async () => {
    db.series[SERIES] = makeSeries({ ownerId: OTHER_SUB });
    await expect(done()).rejects.toBeInstanceOf(NotFoundError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] never returns the raw doneKey in the views', async () => {
    const out: DoneOutcome = await done();
    expect(JSON.stringify(out)).not.toContain('doneKey');
  });
});

describe('closeCurrent and materialisedSeqs (CR-01)', () => {
  it('[FR-095] [CR-01] closing moves currentSeq and deletes every passed seq from the set', async () => {
    await done(1);
    const u = tx()[0]![1]!.Update!;
    expect(u.UpdateExpression).toMatch(/ DELETE #ms :passed$/);
    expect(u.ExpressionAttributeNames).toMatchObject({ '#ms': 'materialisedSeqs' });
    expect(u.ExpressionAttributeValues).toMatchObject({ ':cs': 2, ':passed': new Set([1, 2]) });
  });

  it('[FR-095] [CR-01] the loop that moves past a closed override recomputes the passed seqs', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([OK, OK, OK, { ...FAILED, Item: occWire(2, { state: 'skipped' }) }]))
      .resolves({});
    await done(1);
    const calls = tx();
    expect(calls[0]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':passed': new Set([1, 2]),
    });
    expect(calls[1]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':cs': 3,
      ':passed': new Set([1, 2, 3]),
    });
  });

  it('[FR-095] [CR-01] an ended series removes the whole set and has no DELETE clause', async () => {
    db.series[SERIES] = makeSeries({ recurrence: { type: 'none' } });
    await done(1);
    const u = tx()[0]![1]!.Update!;
    expect(u.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK, #ms');
    expect(u.UpdateExpression).not.toContain('DELETE');
    expect(u.ExpressionAttributeNames).toMatchObject({ '#ms': 'materialisedSeqs' });
  });
});

describe('skipOccurrence (CL-08)', () => {
  const skip = (seq = 1, expectedVersion = 1, reason?: string) =>
    skipOccurrence({
      sub: SUB,
      ref: ref(seq),
      expectedVersion,
      ...(reason === undefined ? {} : { body: { reason } }),
      now: NOW,
    });

  it('[FR-095] [US-035] skips the current occurrence; the next comes from the due-date schedule even when repeating from completion', async () => {
    const out = await skip(1, 1, 'on holiday');
    const [items] = tx();
    expect(items![0]!.Update!.UpdateExpression).toContain('skipReason = :sr');
    expect(items![0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':to': 'skipped',
      ':sr': 'on holiday',
    });
    expect(items![1]!.Update!.ExpressionAttributeValues).not.toHaveProperty(':ad');
    expect(items![3]!.Put!.Item).toMatchObject({
      dueDate: '2027-03-01',
      SK: `OCC#${SERIES}#000002`,
    });
    expect(out).toMatchObject({
      occurrence: { state: 'skipped', skipReason: 'on holiday' },
      next: { seq: 2 },
      etagVersion: 2,
    });
  });

  it('[FR-095] skipping a non-recurring reminder ends the series', async () => {
    db.series[SERIES] = makeSeries({ recurrence: { type: 'none' } });
    const out = await skip();
    expect(out.next).toBeNull();
    expect(tx()[0]![1]!.Update!.ExpressionAttributeValues).toMatchObject({ ':ended': 'ended' });
  });

  it('[NFR-034] If-Match mismatch is 409 with the current occurrence', async () => {
    await expect(skip(1, 9)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { seq: 1, version: 1 } },
    });
  });

  it('[FR-095] a closed occurrence is 409 occurrence_closed', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'done' });
    await expect(skip()).rejects.toMatchObject({ details: { reason: 'occurrence_closed' } });
  });

  it('[FR-095] a projected occurrence is materialised as skipped with its series version as If-Match', async () => {
    const out = await skip(3, 1);
    const [items] = tx();
    expect(items).toHaveLength(3);
    expect(items![0]!.Put).toMatchObject({
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        SK: `OCC#${SERIES}#000003`,
        state: 'skipped',
        dueDate: '2027-06-01',
        GSI1SK: expect.stringContaining('AGD#H#2027-06-01') as string,
      },
    });
    expect(items![1]!.Update).toMatchObject({ Key: { SK: `RSER#${SERIES}` } });
    expect(out.occurrence).toMatchObject({ seq: 3, state: 'skipped', projected: false });
    // CR-08: the cap is a condition now, there is no COUNT query any more.
    expect(
      ddb.commandCalls(QueryCommand).filter((c) => c.args[0].input.Select === 'COUNT'),
    ).toHaveLength(0);
  });

  it('[FR-096] a size failure of the series condition (version and state equal) is 400 too_many_overrides', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          OK,
          { ...FAILED, Item: occWire(0, { PK: 'x', SK: 'y', version: 1, state: 'active' }) },
          OK,
        ]),
      );
    await expect(skip(3, 1)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ code: 'too_many_overrides' }] },
    });
  });

  it('[FR-096] a version failure of the series condition is 409, another owner is 404', async () => {
    const failing = (over: Record<string, unknown>) =>
      cancelled([
        OK,
        { ...FAILED, Item: wire({ ownerId: SUB, version: 1, state: 'active', ...over }) },
        OK,
      ]);
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(failing({ version: 2 }))
      .rejectsOnce(failing({ state: 'cancelled' }))
      .rejectsOnce(failing({ ownerId: OTHER_SUB }));
    await expect(skip(3, 1)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(skip(3, 1)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(skip(3, 1)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-096] [CR-01] materialise adds the seq to materialisedSeqs without a version bump', async () => {
    await skip(3, 1);
    const u = tx()[0]![1]!.Update!;
    expect(u.UpdateExpression).toBe('ADD #ms :seq');
    expect(u.UpdateExpression).not.toContain('#version');
    expect(u.ConditionExpression).toBe(
      '#version = :v AND #state = :active AND (attribute_not_exists(#ms) OR size(#ms) < :cap)',
    );
    expect(u.ExpressionAttributeNames).toEqual({
      '#version': 'version',
      '#state': 'state',
      '#ms': 'materialisedSeqs',
    });
    expect(u.ExpressionAttributeValues).toEqual({
      ':v': 1,
      ':active': 'active',
      ':seq': new Set([3]),
      ':cap': 50,
    });
    expect(u.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
  });

  it('[FR-095] [CR-01] after one materialisation a second projected occurrence acts with the same If-Match', async () => {
    await skip(3, 1);
    await expect(skip(4, 1)).resolves.toMatchObject({ occurrence: { seq: 4, state: 'skipped' } });
    expect(tx()[1]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':v': 1,
      ':seq': new Set([4]),
    });
  });

  it('[FR-095] a lost race materialising the same projected occurrence is 409', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([{ ...FAILED, Item: occWire(3) }, OK, OK]));
    await expect(skip(3, 1)).rejects.toBeInstanceOf(ConflictError);
  });

  it('[FR-095] a stale series version on a projected occurrence is 409', async () => {
    await expect(skip(3, 4)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('[FR-095] a pending override after the current occurrence is closed alone, without touching the series', async () => {
    db.occurrences[`${SERIES}#4`] = makeOcc(4, { dueDate: '2027-09-01' });
    const out = await skip(4, 1);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    const u = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(u.ConditionExpression).toBe('#state = :pending AND #version = :v');
    expect(u.ExpressionAttributeValues).toMatchObject({ ':skipped': 'skipped', ':nv': 2 });
    expect(out.occurrence.state).toBe('skipped');
  });

  it('[NFR-034] a concurrent change of a pending override is 409', async () => {
    db.occurrences[`${SERIES}#4`] = makeOcc(4);
    ddb.on(UpdateCommand).rejects(
      conditionFailed({
        ownerId: SUB,
        petId: PET,
        seriesId: SERIES,
        seq: 4,
        title: 't',
        category: 'other',
        dueDate: '2027-09-01',
        state: 'done',
        version: 3,
      }),
    );
    await expect(skip(4, 1)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { state: 'done' } },
    });
  });

  it('[FR-054] an archived pet refuses skip', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    await expect(skip()).rejects.toBeInstanceOf(ResourceReadOnlyError);
  });
});

// ---------------------------------------------------------------------------
// 005: doses and appointments
// ---------------------------------------------------------------------------

const makeAppointment = (over: Record<string, unknown> = {}) =>
  makeSeries({
    kind: 'appointment',
    managedBy: 'record',
    category: 'appointment',
    title: 'Contrôle annuel',
    anchorDate: '2026-12-24',
    dueTime: '15:00',
    recurrence: { type: 'none' },
    leadDays: [1],
    sourceRecordId: RECORD_ID,
    currentSeq: 1,
    ...over,
  });
const apptOcc = (over: Record<string, unknown> = {}) =>
  makeOcc(1, {
    category: 'appointment',
    title: 'Contrôle annuel',
    dueDate: '2026-12-24',
    dueTime: '15:00',
    ...over,
  });
const seedAppointment = (): void => {
  db.series[SERIES] = makeAppointment();
  db.occurrences[`${SERIES}#1`] = apptOcc();
};

describe('[FR-071] doses: reads and actions (CL-09)', () => {
  beforeEach(() => seedDose(db));

  it('[FR-071] the current dose offers Given, Skipped and the course; the series view is a verbatim dose series', async () => {
    const out = await getOccurrence(SUB, doseRef(10), NOW);
    expect(out.current).toBe(true);
    expect(out.actions).toEqual(['done', 'skip', 'open_course']);
    expect(out.series).toMatchObject({
      kind: 'dose',
      managed: true,
      courseStart: '2026-12-20',
      courseEnd: '2026-12-31',
    });
    expect(out.series.dosageText).toBe('  1 comprimé matin et soir\n');
    expect(out.etagVersion).toBe(1);
  });

  it('[FR-073] the detail carries the record summary with the dosage verbatim', async () => {
    ddb.on(GetCommand, { Key: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` } }).resolves({
      Item: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}`, ownerId: SUB, category: 'medication' },
    });
    const out = await getOccurrence(SUB, doseRef(10), NOW);
    expect(out.record).toEqual({
      recordId: RECORD_ID,
      category: 'medication',
      title: 'Amoxicilline',
      dosageText: '  1 comprimé matin et soir\n',
    });
  });

  it('[FR-071] a projected past dose reads as version 0 and can be marked; a later dose only opens the course', async () => {
    const past = await getOccurrence(SUB, doseRef(9), NOW);
    expect(past.occurrence).toMatchObject({
      projected: true,
      version: 0,
      dueTime: '08:00',
      category: 'medication',
    });
    expect(past.actions).toEqual(['done', 'skip', 'open_course']);
    expect(past.etagVersion).toBe(0);
    const later = await getOccurrence(SUB, doseRef(12), NOW);
    expect(later.actions).toEqual(['open_course']);
  });

  it('[FR-071] a dose past the course end is a 404', async () => {
    await expect(getOccurrence(SUB, doseRef(99), NOW)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-071] Given on the current dose: one transaction closes it, moves the chain and puts the next dose', async () => {
    const out = await doneOccurrence({ sub: SUB, ref: doseRef(10), idempotencyKey: KEY, now: NOW });
    expect(out.replay).toBe(false);
    expect(out.result.occurrence).toMatchObject({
      state: 'done',
      completedOn: '2026-12-24',
      completedAt: NOW.toISOString(),
    });
    expect(out.result.next).toMatchObject({ seq: 11, dueDate: '2026-12-25', dueTime: '08:00' });
    expect(out.result.series).toMatchObject({ kind: 'dose' });
    expect(out.result.recordPrefill).toBeNull();
    expect(tx()[0]).toHaveLength(4);
  });

  it('[FR-071] a dose of a later day answers dose_in_future, one of today after the current dose dose_not_current', async () => {
    // the current dose (9, 08:00) is still ahead of `EARLY`: a stale chain is re-seeded first (CL-09), see below
    const EARLY = new Date('2026-12-24T04:00:00.000Z');
    seedDose(db, { currentSeq: 9 });
    db.occurrences[`${DOSE_SERIES}#9`] = makeDoseOcc(9, '2026-12-24', '08:00');
    delete db.occurrences[`${DOSE_SERIES}#10`];
    await expect(
      doneOccurrence({ sub: SUB, ref: doseRef(10), idempotencyKey: KEY, now: EARLY }),
    ).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'dose_not_current' },
    });
    await expect(
      doneOccurrence({ sub: SUB, ref: doseRef(11), idempotencyKey: KEY, now: EARLY }),
    ).rejects.toMatchObject({ details: { reason: 'dose_in_future' } });
    await expect(
      skipOccurrence({ sub: SUB, ref: doseRef(11), expectedVersion: 0, now: EARLY }),
    ).rejects.toMatchObject({ details: { reason: 'dose_in_future' } });
    expect(tx()).toHaveLength(0);
  });

  it('[FR-071] a past dose is put once; a skip needs If-Match v0', async () => {
    const out = await skipOccurrence({
      sub: SUB,
      ref: doseRef(9),
      expectedVersion: 0,
      body: { reason: 'vomi' },
      now: NOW,
    });
    expect(out.occurrence).toMatchObject({ seq: 9, state: 'skipped', skipReason: 'vomi' });
    expect(out.next).toBeNull();
    expect(tx()[0]![1]!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    // M-4 (A7): a dose that is no longer stored cannot match a stale If-Match; it is re-dispatched, not 409.
    const stale = await skipOccurrence({
      sub: SUB,
      ref: doseRef(8),
      expectedVersion: 3,
      now: NOW,
    });
    expect(stale.occurrence).toMatchObject({ seq: 8, state: 'skipped' });
  });

  it('[NFR-034] A7: a second loss on the current dose answers 409 VERSION_CONFLICT', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([FAILED, OK, OK, OK]));
    await expect(
      doneOccurrence({ sub: SUB, ref: doseRef(10), idempotencyKey: KEY, now: NOW }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(tx()).toHaveLength(2); // first pass + the one re-dispatch
  });

  it('[NFR-010] a pet that is not active refuses a dose mark', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    await expect(
      doneOccurrence({ sub: SUB, ref: doseRef(10), idempotencyKey: KEY, now: NOW }),
    ).rejects.toMatchObject({ details: { reason: 'pet_not_active' } });
  });

  it('[NFR-010] a dose of another owner is a 404', async () => {
    seedDose(db, { ownerId: OTHER_SUB });
    await expect(
      doneOccurrence({ sub: SUB, ref: doseRef(10), idempotencyKey: KEY, now: NOW }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-071] a closed dose: same key replays, another key is a 409, a skipped one is read-only', async () => {
    db.occurrences[`${DOSE_SERIES}#10`] = makeDoseOcc(10, '2026-12-24', '20:00', {
      state: 'done',
      doneKey: doneKeyHash(SUB, KEY),
      version: 2,
    });
    const replay = await doneOccurrence({
      sub: SUB,
      ref: doseRef(10),
      idempotencyKey: KEY,
      now: NOW,
    });
    expect(replay.replay).toBe(true);
    await expect(
      doneOccurrence({
        sub: SUB,
        ref: doseRef(10),
        idempotencyKey: 'other-key-0123456789ab',
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    db.occurrences[`${DOSE_SERIES}#10`] = makeDoseOcc(10, '2026-12-24', '20:00', {
      state: 'skipped',
    });
    await expect(
      doneOccurrence({ sub: SUB, ref: doseRef(10), idempotencyKey: KEY, now: NOW }),
    ).rejects.toMatchObject({
      details: { reason: 'occurrence_closed' },
    });
  });

  it('[FR-071] the dose occurrence id matches its key', () => {
    expect(doseOccId(10)).toBe(`${PET}.${DOSE_SERIES}.000010`);
    expect(makeDoseSeries().kind).toBe('dose');
  });
});

describe('[FR-077] appointments: reads and the internal API (CL-10)', () => {
  beforeEach(() => seedAppointment());

  it('[FR-077] a due appointment offers Snooze, Took place, Cancelled and the record; never Skip or Done', async () => {
    const out = await getOccurrence(SUB, ref(1), NOW);
    expect(out.series).toMatchObject({ kind: 'appointment', managed: true });
    expect(out.actions).toEqual([
      'snooze',
      'complete_appointment',
      'cancel_appointment',
      'open_record',
    ]);
  });

  it('[FR-077] a future appointment cannot be completed yet', async () => {
    db.occurrences[`${SERIES}#1`] = apptOcc({ dueDate: '2026-12-30' });
    const out = await getOccurrence(SUB, ref(1), NOW);
    expect(out.actions).toEqual(['snooze', 'cancel_appointment', 'open_record']);
  });

  it('[FR-077] Done and Skip on an appointment answer managed_by_record', async () => {
    await expect(done(1)).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'managed_by_record' },
    });
    await expect(
      skipOccurrence({ sub: SUB, ref: ref(1), expectedVersion: 1, now: NOW }),
    ).rejects.toMatchObject({ details: { reason: 'managed_by_record' } });
    expect(tx()).toHaveLength(0);
  });

  it('[FR-077] loadAppointment returns the series and its single occurrence, or nothing', async () => {
    expect(await loadAppointment(SUB, PET, SERIES)).toMatchObject({
      series: { kind: 'appointment' },
      occurrence: { seq: 1 },
    });
    expect(await loadAppointment(OTHER_SUB, PET, SERIES)).toBeUndefined();
    db.series[SERIES] = makeSeries();
    expect(await loadAppointment(SUB, PET, SERIES)).toBeUndefined();
  });

  it('[FR-077] complete closes the occurrence done and ends the series, conditioned on the record (never the version)', () => {
    const [occ, series] = appointmentCloseItems({
      sub: SUB,
      recordId: RECORD_ID,
      series: makeAppointment(),
      occurrence: apptOcc(),
      outcome: 'done',
      completedOn: '2026-12-24',
      now: NOW,
    });
    expect(occ!.Update!.ConditionExpression).toBe('#state = :pending');
    expect(occ!.Update!.ExpressionAttributeValues).toMatchObject({
      ':to': 'done',
      ':co': '2026-12-24',
    });
    expect(String(occ!.Update!.ExpressionAttributeValues![':agenda'])).toMatch(
      /^AGD#H#2026-12-24#15:00#/,
    );
    expect(series!.Update!.ConditionExpression).toBe(
      'sourceRecordId = :rid AND ownerId = :sub AND #state = :active',
    );
    expect(series!.Update!.UpdateExpression).toContain('REMOVE currentSeq, GSI1PK, GSI1SK');
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({
      ':ended': 'ended',
      ':rid': RECORD_ID,
    });
  });

  it('[FR-076] cancel closes the occurrence and the series as cancelled by the user', () => {
    const [occ, series] = appointmentCloseItems({
      sub: SUB,
      recordId: RECORD_ID,
      series: makeAppointment(),
      occurrence: apptOcc(),
      outcome: 'cancelled',
      now: NOW,
    });
    expect(occ!.Update!.ExpressionAttributeValues).toMatchObject({
      ':to': 'cancelled',
      ':user': 'user',
    });
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({
      ':cancelled': 'cancelled',
      ':user': 'user',
    });
  });

  it('[FR-076] reschedule rewrites the series anchor and the occurrence keys, and drops a snooze', () => {
    const [series, occ] = appointmentRescheduleItems({
      sub: SUB,
      recordId: RECORD_ID,
      series: makeAppointment(),
      occurrence: apptOcc(),
      dueDate: '2027-01-05',
      dueTime: '10:30',
      now: NOW,
    });
    expect(series!.Update!.ConditionExpression).not.toMatch(/version/i);
    expect(series!.Update!.ExpressionAttributeValues).toMatchObject({
      ':dd': '2027-01-05',
      ':dt': '10:30',
    });
    expect(occ!.Update!.UpdateExpression).toContain('REMOVE #snoozedUntil');
    expect(occ!.Update!.ExpressionAttributeValues).toMatchObject({
      ':lsi': expect.stringContaining('OCC#2027-01-05#') as string,
      ':agenda': expect.stringContaining('AGD#P#2027-01-05#10:30#') as string,
    });
  });

  it('[FR-076] settling a closed appointment deletes its entries; a rescheduled one is re-planned', async () => {
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000001#L001` }];
    await settleAppointmentEntries({
      sub: SUB,
      series: makeAppointment(),
      occurrence: null,
      now: NOW,
    });
    expect(batchDeletes()).toEqual([`NE#${PET}#${SERIES}#000001#L001`]);
    ddb.resetHistory();
    await settleAppointmentEntries({
      sub: SUB,
      series: makeAppointment(),
      occurrence: apptOcc({ dueDate: '2027-01-05' }),
      now: NOW,
    });
    expect(batchPuts().some((sk) => sk.endsWith('#000001#L001'))).toBe(true);
  });
});
