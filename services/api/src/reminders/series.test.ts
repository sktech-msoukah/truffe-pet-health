// Tests of the reminder series domain [US-033] [US-035] [FR-090] [FR-091] [FR-097] [FR-099] [NFR-034]
// (CL-01, CL-02, CL-11, CL-13; data-model 004-A, 004-F, 004-G, 004-H, section 4).
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { ReminderCreate } from '@truffe-pet-health/shared/api/reminders';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  ConflictError,
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  cancelSeries,
  cancelSeriesByKey,
  cancelSeriesForPet,
  cancelTripSeries,
  createSeries,
  deleteSeries,
  findOwnedSeries,
  getSeries,
  listSeries,
} from './series.ts';
import {
  FAILED,
  NOW,
  OK,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SERIES,
  SUB,
  DOSE_SERIES,
  makeDoseOcc,
  makeDoseSeries,
  seedDose,
  cancelled,
  conditionFailed,
  installDb,
  makeOcc,
  makeSeries,
  newDb,
  seed,
  wire,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const KEY = 'key-0123456789abcdef';
let db: Db;

const body = (over: Partial<ReminderCreate> = {}): ReminderCreate => ({
  petId: PET,
  title: 'Vermifuge',
  category: 'antiparasitic',
  dueDate: '2026-12-31',
  recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
  repeatFrom: 'completion',
  leadDays: [7, 0],
  channels: ['inapp', 'email'],
  ...over,
});
const create = (over: Partial<ReminderCreate> = {}, key = KEY) =>
  createSeries({ sub: SUB, idempotencyKey: key, body: body(over), now: NOW });

const tx = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const batchItems = () =>
  ddb.commandCalls(BatchWriteCommand).flatMap((c) => c.args[0].input.RequestItems!.main!);

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = newDb();
  installDb(ddb, db);
});

describe('createSeries (004-A)', () => {
  it('[FR-090] [US-033] puts the series and the first occurrence in one transaction with the META check', async () => {
    const result = await create();
    expect(result.replay).toBe(false);
    expect(result.seriesId).toBe(idFromKey(SUB, 'reminder', KEY));
    const [items] = tx();
    expect(items).toHaveLength(3);
    expect(items![0]!.ConditionCheck).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: 'META' },
      ConditionExpression: 'ownerId = :sub AND #status = :active',
    });
    expect(items![1]!.Put).toMatchObject({
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        SK: `RSER#${result.seriesId}`,
        GSI1PK: `USER#${SUB}`,
        GSI1SK: `RSER#${PET}#${result.seriesId}`,
        ownerId: SUB,
        state: 'active',
        currentSeq: 1,
        anchorSeq: 1,
        leadDays: [7, 0],
        version: 1,
      },
    });
    expect(items![2]!.Put).toMatchObject({
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        SK: `OCC#${result.seriesId}#000001`,
        LSI1SK: `OCC#2026-12-31#${result.seriesId}#000001`,
        GSI1SK: `AGD#P#2026-12-31#--:--#${PET}#${result.seriesId}#000001`,
        state: 'pending',
        seq: 1,
      },
    });
    expect(result.current).toMatchObject({ seq: 1, dueDate: '2026-12-31', state: 'due_soon' });
    expect(result.series).toMatchObject({ recurring: true, version: 1 });
  });

  it('[FR-101] writes the entries after the commit, dropping the past lead', async () => {
    await create();
    const puts = batchItems().map((r) => String((r.PutRequest!.Item as { SK: string }).SK));
    expect(puts.map((sk) => sk.split('#').pop())).toEqual(['L000', 'F001', 'F007']);
  });

  it('[NFR-034] the series id only depends on the owner and the Idempotency-Key', async () => {
    const a = await create({}, KEY);
    const b = await create({ title: 'Other' }, KEY);
    const c = await create({}, 'another-key-0123456789');
    expect(b.seriesId).toBe(a.seriesId);
    expect(c.seriesId).not.toBe(a.seriesId);
    expect(idFromKey(OTHER_SUB, 'reminder', KEY)).not.toBe(a.seriesId);
  });

  it('[NFR-034] a retried create answers the existing series (replay) and rewrites its entries', async () => {
    const id = idFromKey(SUB, 'reminder', KEY);
    const existing = makeSeries({ SK: `RSER#${id}` });
    seed(db, existing, makeOcc(1, { seriesId: id, SK: `OCC#${id}#000001`, dueDate: '2026-12-31' }));
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, { ...FAILED, Item: wire({ ownerId: SUB }) }, OK]));
    const result = await create();
    expect(result.replay).toBe(true);
    expect(result.seriesId).toBe(id);
    expect(result.series.seriesId).toBe(id);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[NFR-034] the replay reason wins even when the META check failed in the same transaction', async () => {
    const id = idFromKey(SUB, 'reminder', KEY);
    seed(db, makeSeries({ SK: `RSER#${id}`, currentSeq: 1 }));
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { ...FAILED, Item: wire({ ownerId: SUB, status: 'deceased' }) },
          { ...FAILED, Item: wire({ ownerId: SUB }) },
          OK,
        ]),
      );
    await expect(create()).resolves.toMatchObject({ replay: true });
  });

  it('[NFR-034] a replay after the pet was archived still answers 200', async () => {
    const id = idFromKey(SUB, 'reminder', KEY);
    seed(db, makeSeries({ SK: `RSER#${id}` }), makeOcc(1, { seriesId: id }));
    db.pet = { ...db.pet!, status: 'deceased' };
    await expect(create()).resolves.toMatchObject({ replay: true });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-054] an archived pet refuses a new series with 409 pet_not_active', async () => {
    db.pet = { ...db.pet!, status: 'rehomed' };
    await expect(create()).rejects.toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
  });

  it('[FR-054] the pet archived during the request is refused through the META check', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([{ ...FAILED, Item: wire({ ownerId: SUB, status: 'deceased' }) }, OK, OK]),
      );
    await expect(create()).rejects.toBeInstanceOf(ResourceReadOnlyError);
  });

  it('[NFR-010] a pet of another owner is 404, as is a pet in deletion', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    await expect(create()).rejects.toBeInstanceOf(NotFoundError);
    db.pet = { ...db.pet, ownerId: SUB, status: 'deleting' };
    await expect(create()).rejects.toBeInstanceOf(NotFoundError);
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([{ ...FAILED, Item: wire({ ownerId: OTHER_SUB, status: 'active' }) }, OK, OK]),
      );
    db.pet = { ...db.pet, status: 'active', ownerId: SUB };
    await expect(create()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[NFR-010] an existing series of another owner under the same id is not a replay', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, { ...FAILED, Item: wire({ ownerId: OTHER_SUB }) }, OK]));
    await expect(create()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-090] a due date outside today - 5 years and today + 10 years in the owner zone is out_of_range', async () => {
    for (const dueDate of ['2021-12-23', '2036-12-25']) {
      await expect(create({ dueDate })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { issues: [{ path: ['body', 'dueDate'], code: 'out_of_range' }] },
      });
    }
    await expect(create({ dueDate: '2021-12-24' })).resolves.toBeDefined();
    await expect(create({ dueDate: '2036-12-24' }, 'k2-0123456789abcdef')).resolves.toBeDefined();
  });

  it('[NFR-023] today is computed in the owner zone, not in UTC', async () => {
    db.profile = { ...db.profile, timeZone: 'Pacific/Kiritimati' }; // UTC+14: already 2026-12-25
    await expect(create({ dueDate: '2036-12-25' })).resolves.toBeDefined();
  });

  it('[NFR-034] a transaction conflict is retried, then 503 (never 404 or 409)', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled([{ Code: 'TransactionConflict' }, OK, OK]))
      .resolves({});
    await expect(create()).resolves.toMatchObject({ replay: false });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    ddb.on(TransactWriteCommand).rejects(cancelled([{ Code: 'ThrottlingError' }, OK, OK]));
    await expect(create({}, 'k3-0123456789abcdef')).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('[FR-071] a dose series (005) keeps its kind and the trip source (010)', async () => {
    await createSeries({
      sub: SUB,
      idempotencyKey: KEY,
      body: body(),
      kind: 'dose',
      sourceTripId: PET,
      now: NOW,
    });
    expect(tx()[0]![1]!.Put!.Item).toMatchObject({ kind: 'dose', sourceTripId: PET });
  });

  it('[FR-091] a non-recurring reminder keeps its time and notes', async () => {
    const result = await create({
      recurrence: { type: 'none' },
      dueTime: '08:30',
      notes: 'bring the book',
      leadDays: [],
    });
    expect(result.current).toMatchObject({ dueTime: '08:30', notes: 'bring the book' });
    expect(tx()[0]![2]!.Put!.Item).toMatchObject({
      GSI1SK: expect.stringContaining('#08:30#') as string,
    });
  });
});

describe('listSeries and getSeries (AP-16)', () => {
  it('[FR-090] the active series of the user come from the sparse GSI1', async () => {
    seed(db, makeSeries());
    const items = await listSeries({ sub: SUB });
    expect(items).toHaveLength(1);
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q).toMatchObject({ IndexName: 'GSI1' });
    expect(q.ExpressionAttributeValues).toMatchObject({ ':pk': `USER#${SUB}`, ':prefix': 'RSER#' });
  });

  it('[FR-090] the series of a pet are read in its partition and filtered by state', async () => {
    seed(db, makeSeries());
    seed(db, makeSeries({ SK: 'RSER#OTHERSERIES0000000000000A', state: 'cancelled' }));
    expect(await listSeries({ sub: SUB, petId: PET, state: 'all' })).toHaveLength(2);
    expect(await listSeries({ sub: SUB, petId: PET, state: 'cancelled' })).toHaveLength(1);
    expect(await listSeries({ sub: SUB, petId: PET })).toHaveLength(1);
  });

  it('[NFR-010] a foreign pet is 404 and a foreign series is never listed', async () => {
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    await expect(listSeries({ sub: SUB, petId: PET })).resolves.toEqual([]);
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    await expect(listSeries({ sub: SUB, petId: PET })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-097] cancelled series are found through each pet when asked without a pet', async () => {
    seed(db, makeSeries({ state: 'cancelled' }));
    expect(await listSeries({ sub: SUB, state: 'cancelled' })).toHaveLength(1);
  });

  it('[FR-086] findOwnedSeries finds a series with no GSI1 key through one BatchGetItem', async () => {
    seed(db, makeSeries({ state: 'cancelled' }));
    const found = await findOwnedSeries(SUB, SERIES);
    expect(found.state).toBe('cancelled');
  });

  it('[NFR-010] an unknown, foreign or deleted series is 404', async () => {
    await expect(findOwnedSeries(SUB, SERIES)).rejects.toBeInstanceOf(NotFoundError);
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    await expect(findOwnedSeries(SUB, SERIES)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-086] the detail holds the current occurrence and the closed history, newest first', async () => {
    seed(
      db,
      makeSeries({ currentSeq: 3 }),
      makeOcc(1, { state: 'done', completedOn: '2026-12-02' }),
      makeOcc(2, { state: 'skipped' }),
      makeOcc(3, { dueDate: '2027-03-01' }),
    );
    const detail = await getSeries(SUB, SERIES, NOW);
    expect(detail.current).toMatchObject({ seq: 3, dueDate: '2027-03-01' });
    expect(detail.history.map((h) => h.seq)).toEqual([2, 1]);
    expect(detail.version).toBe(1);
  });
});

describe('cancelSeries (004-F)', () => {
  const run = (expectedVersion = 1) =>
    cancelSeries({ sub: SUB, seriesId: SERIES, expectedVersion, now: NOW });
  const updates = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);

  beforeEach(() => {
    seed(
      db,
      makeSeries({ currentSeq: 2 }),
      makeOcc(1, { state: 'done' }),
      makeOcc(2, { dueDate: '2027-03-01' }),
      makeOcc(5, { dueDate: '2027-12-01' }),
    );
    db.entries = [
      { PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000002#L007` },
      { PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000002#F001` },
    ];
  });

  it('[FR-097] [US-035] cancels the series, its pending occurrences and its entries; history is kept', async () => {
    const result = await run();
    const [series, ...occs] = updates();
    expect(series).toMatchObject({
      ConditionExpression: '#version = :v AND ownerId = :sub',
      UpdateExpression: expect.stringContaining('REMOVE GSI1PK, GSI1SK') as string,
    });
    expect(series!.ExpressionAttributeValues).toMatchObject({
      ':cancelled': 'cancelled',
      ':reason': 'user',
      ':next': 2,
    });
    // Pending items from currentSeq: the current one and the later override, not the history.
    expect(occs.map((u) => (u.Key as { SK: string }).SK)).toEqual([
      `OCC#${SERIES}#000002`,
      `OCC#${SERIES}#000005`,
    ]);
    expect(occs[0]!.ExpressionAttributeValues).toMatchObject({
      ':cancelled': 'cancelled',
      ':reason': 'user',
      ':agenda': `AGD#H#2027-03-01#--:--#${PET}#${SERIES}#000002`,
    });
    expect(occs[0]!.ConditionExpression).toBe('#state = :pending');
    const q = ddb
      .commandCalls(QueryCommand)
      .find((c) => c.args[0].input.KeyConditionExpression?.includes('BETWEEN'))!;
    expect(q.args[0].input.ExpressionAttributeValues).toMatchObject({
      ':lo': `OCC#${SERIES}#000002`,
      ':hi': `OCC#${SERIES}#999999`,
    });
    expect(q.args[0].input.FilterExpression).toBe('#state = :pending');
    expect(batchItems()).toHaveLength(2);
    expect(result.series.state).toBe('active'); // the mocked table is not rewritten by the stub
  });

  it('[NFR-034] If-Match mismatch is 409 VERSION_CONFLICT with the current series', async () => {
    await expect(run(7)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { seriesId: SERIES, version: 1 } },
    });
    expect(updates()).toHaveLength(0);
  });

  it('[NFR-034] a version race at write time is 409 with the fresh series', async () => {
    ddb.on(UpdateCommand).rejects(
      conditionFailed({
        ...makeSeries(),
        version: 2,
        state: 'active',
        ownerId: SUB,
        petId: PET,
        SK: `RSER#${SERIES}`,
        title: 't',
        category: 'other',
        anchorDate: '2026-12-01',
        repeatFrom: 'due',
        createdAt: 'a',
        updatedAt: 'b',
      }),
    );
    await expect(run()).rejects.toBeInstanceOf(ConflictError);
  });

  it('[NFR-034] a cancelled series answers again and re-runs the occurrence and entry steps (idempotent)', async () => {
    db.series[SERIES] = { ...db.series[SERIES]!, state: 'cancelled', version: 2 };
    await run(1);
    const sk = updates().map((u) => (u.Key as { SK: string }).SK);
    expect(sk).not.toContain(`RSER#${SERIES}`);
    expect(sk).toContain(`OCC#${SERIES}#000002`);
    expect(batchItems()).toHaveLength(2);
    await run(1);
    expect(ddb.commandCalls(UpdateCommand).length).toBeGreaterThan(0);
  });

  it('[FR-097] an occurrence closed by a concurrent action is skipped, not an error', async () => {
    ddb.on(UpdateCommand).resolvesOnce({}).rejectsOnce(conditionFailed()).resolves({});
    await expect(run()).resolves.toBeDefined();
  });

  it('[NFR-010] a series of another owner is 404', async () => {
    db.series[SERIES] = { ...db.series[SERIES]!, ownerId: OTHER_SUB };
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('cancelSeriesForPet (FR-099, 004-H)', () => {
  const OTHER_SERIES = 'OTHERSERIES0000000000000A';

  it('[FR-099] [US-022] cancels every active series of the pet with reason pet_inactive and deletes its entries', async () => {
    seed(db, makeSeries(), makeOcc(1));
    seed(
      db,
      makeSeries({ SK: `RSER#${OTHER_SERIES}`, currentSeq: 1 }),
      makeOcc(1, { seriesId: OTHER_SERIES, SK: `OCC#${OTHER_SERIES}#000001` }),
    );
    seed(db, makeSeries({ SK: 'RSER#ENDEDSERIES000000000000A', state: 'ended' }));
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000001#L000` }];
    await expect(cancelSeriesForPet(SUB, PET, NOW)).resolves.toEqual({ cancelledSeries: 2 });
    const seriesUpdates = ddb
      .commandCalls(UpdateCommand)
      .filter((c) => String((c.args[0].input.Key as { SK: string }).SK).startsWith('RSER#'));
    expect(seriesUpdates).toHaveLength(2);
    expect(seriesUpdates[0]!.args[0].input.ExpressionAttributeValues).toMatchObject({
      ':reason': 'pet_inactive',
    });
    const q = ddb
      .commandCalls(QueryCommand)
      .map((c) => String(c.args[0].input.ExpressionAttributeValues![':prefix']));
    expect(q).toContain(`NE#${PET}#`);
    expect(batchItems().length).toBeGreaterThanOrEqual(1);
  });

  it('[NFR-010] never touches a series of another owner', async () => {
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    await expect(cancelSeriesForPet(SUB, PET, NOW)).resolves.toEqual({ cancelledSeries: 0 });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-099] retries a version race without If-Match', async () => {
    seed(db, makeSeries());
    ddb
      .on(UpdateCommand)
      .rejectsOnce(conditionFailed({ ...makeSeries(), version: 2 }))
      .resolves({});
    await expect(cancelSeriesForPet(SUB, PET, NOW)).resolves.toEqual({ cancelledSeries: 1 });
    const first = ddb.commandCalls(UpdateCommand)[0]!.args[0].input.ExpressionAttributeValues!;
    const second = ddb.commandCalls(UpdateCommand)[1]!.args[0].input.ExpressionAttributeValues!;
    expect([first[':v'], second[':v']]).toEqual([1, 2]);
  });

  it('[FR-099] one failing series does not stop the others, the error is rethrown at the end', async () => {
    seed(db, makeSeries());
    seed(db, makeSeries({ SK: `RSER#${OTHER_SERIES}` }));
    ddb.on(UpdateCommand).rejectsOnce(new Error('boom')).resolves({});
    await expect(cancelSeriesForPet(SUB, PET, NOW)).rejects.toThrow('boom');
    const seriesUpdates = ddb
      .commandCalls(UpdateCommand)
      .filter((c) => String((c.args[0].input.Key as { SK: string }).SK).startsWith('RSER#'));
    expect(seriesUpdates).toHaveLength(2);
  });
});

describe('deleteSeries (004-G)', () => {
  const run = (extra: { maxItems?: number; budgetMs?: number; expectedVersion?: number } = {}) =>
    deleteSeries({ sub: SUB, seriesId: SERIES, expectedVersion: 1, ...extra });

  beforeEach(() => {
    seed(db, makeSeries(), makeOcc(1, { state: 'done' }), makeOcc(2), makeOcc(3));
    db.entries = [{ PK: `USER#${SUB}`, SK: `NE#${PET}#${SERIES}#000002#L000` }];
  });

  it('[FR-097] [US-035] deletes the occurrences and the entries, and the series item LAST', async () => {
    await expect(run()).resolves.toEqual({ status: 'deleted' });
    const order = ddb.calls().map((c) => c.args[0].constructor.name);
    expect(order.lastIndexOf('DeleteCommand')).toBe(order.length - 1);
    const deleted = batchItems().map((r) => (r.DeleteRequest!.Key as { SK: string }).SK);
    expect(deleted).toEqual([
      `OCC#${SERIES}#000003`,
      `OCC#${SERIES}#000002`,
      `OCC#${SERIES}#000001`,
      `NE#${PET}#${SERIES}#000002#L000`,
    ]);
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({
      PK: `PET#${PET}`,
      SK: `RSER#${SERIES}`,
    });
  });

  it('[NFR-034] If-Match mismatch is 409 and nothing is deleted', async () => {
    await expect(run({ expectedVersion: 4 })).rejects.toBeInstanceOf(ConflictError);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a series larger than the budget answers deleting and keeps the series item for the retry', async () => {
    await expect(run({ maxItems: 2 })).resolves.toEqual({ status: 'deleting' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(batchItems().length).toBeLessThanOrEqual(2);
  });

  it('[NFR-034] the time budget also answers deleting', async () => {
    await expect(run({ budgetMs: -1 })).resolves.toEqual({ status: 'deleting' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a retry after a partial delete still finds the series and finishes', async () => {
    delete db.occurrences[`${SERIES}#1`];
    delete db.occurrences[`${SERIES}#2`];
    await expect(run()).resolves.toEqual({ status: 'deleted' });
  });

  it('[FR-097] a deleted series is 404, and a series of another owner too', async () => {
    delete db.series[SERIES];
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-097] a concurrent delete of the series item is 404', async () => {
    ddb.on(DeleteCommand).rejects(conditionFailed());
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('only reads the pet partition of the series (no Scan)', async () => {
    await run();
    const q = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.ExpressionAttributeValues?.[':prefix'] === `OCC#${SERIES}#`)!;
    expect(q.ExpressionAttributeValues).toMatchObject({ ':pk': `PET#${PET}` });
    expect(ddb.commandCalls(GetCommand).length).toBeGreaterThan(0);
  });
});

describe('[FR-071] [FR-076] managed series (CL-09, CL-10)', () => {
  it('[FR-076] an appointment series is created managed by its record, with no follow-ups requested', async () => {
    const out = await createSeries({
      sub: SUB,
      idempotencyKey: 'appointment-key-0123456789',
      kind: 'appointment',
      body: {
        petId: PET,
        title: 'Contrôle annuel',
        category: 'appointment',
        dueDate: '2026-12-31',
        dueTime: '15:00',
        recurrence: { type: 'none' },
        repeatFrom: 'completion',
        leadDays: [1],
        channels: ['inapp', 'email'],
        sourceRecordId: RECORD_ID,
      },
      now: NOW,
    });
    expect(out.series).toMatchObject({
      kind: 'appointment',
      managed: true,
      sourceRecordId: RECORD_ID,
    });
    const put = tx()[0]![1]!.Put!.Item as Record<string, unknown>;
    expect(put).toMatchObject({
      kind: 'appointment',
      managedBy: 'record',
      category: 'appointment',
    });
    expect(
      batchItems().some((r) =>
        String((r.PutRequest?.Item as { SK?: string })?.SK).endsWith('#L001'),
      ),
    ).toBe(true);
  });

  it('[FR-071] the 004 cancel and delete routes answer managed_by_record on a dose series', async () => {
    seedDose(db);
    await expect(
      cancelSeries({ sub: SUB, seriesId: DOSE_SERIES, expectedVersion: 1, now: NOW }),
    ).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'managed_by_record' },
    });
    await expect(
      deleteSeries({ sub: SUB, seriesId: DOSE_SERIES, expectedVersion: 1 }),
    ).rejects.toMatchObject({ details: { reason: 'managed_by_record' } });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('[FR-172] the 004 cancel route accepts a trip series (editable, not record-managed)', async () => {
    seed(db, makeSeries({ kind: 'trip', sourceTripId: '01JDZ2B3C4D5E6F7G8H9J0K1M2' }), makeOcc(1));
    await expect(
      cancelSeries({ sub: SUB, seriesId: SERIES, expectedVersion: 1, now: NOW }),
    ).resolves.toBeDefined();
    expect(ddb.commandCalls(UpdateCommand).length).toBeGreaterThan(0);
  });

  it('[FR-071] the record layer bypasses the guard and needs no version (a chain step bumps it)', async () => {
    seedDose(db, { version: 7 });
    db.occurrences[`${DOSE_SERIES}#9`] = makeDoseOcc(9, '2026-12-24', '08:00', { state: 'done' });
    const out = await deleteSeries({ sub: SUB, seriesId: DOSE_SERIES, internal: true });
    expect(out).toEqual({ status: 'deleted' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
    seedDose(db, { version: 7 });
    await cancelSeries({
      sub: SUB,
      seriesId: DOSE_SERIES,
      internal: true,
      now: NOW,
    });
    const marks = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
    expect(marks[0]!.ExpressionAttributeValues).toMatchObject({ ':cancelled': 'cancelled' });
  });

  it('[FR-099] the pet listener still cancels dose and appointment series (no guard)', async () => {
    seedDose(db);
    const out = await cancelSeriesForPet(SUB, PET, NOW);
    expect(out.cancelledSeries).toBe(1);
    expect(makeDoseSeries().kind).toBe('dose');
  });
});

describe('cancelSeriesByKey and cancelTripSeries (010 CL-19, CL-20)', () => {
  const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1M2';
  const updates = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
  const seriesCancelled = () =>
    updates().filter((u) => (u.Key as { SK: string }).SK === `RSER#${SERIES}`);

  beforeEach(() => {
    seed(db, makeSeries({ kind: 'trip', sourceTripId: TRIP, currentSeq: 1 }), makeOcc(1));
  });

  it('[FR-172] cancels one series by petId + seriesId, no GSI1 query and no BatchGetItem', async () => {
    expect(await cancelSeriesByKey({ sub: SUB, petId: PET, seriesId: SERIES, now: NOW })).toBe(
      'cancelled',
    );
    expect(seriesCancelled()).toHaveLength(1);
    expect(ddb.commandCalls(QueryCommand).some((c) => c.args[0].input.IndexName === 'GSI1')).toBe(
      false,
    );
  });

  it('[NFR-010] a series of another owner, a missing one and a cancelled one are no-ops', async () => {
    expect(
      await cancelSeriesByKey({ sub: OTHER_SUB, petId: PET, seriesId: SERIES, now: NOW }),
    ).toBe('skipped');
    expect(
      await cancelSeriesByKey({ sub: SUB, petId: PET, seriesId: 'X'.repeat(26), now: NOW }),
    ).toBe('skipped');
    expect(updates()).toHaveLength(0);
    seed(db, makeSeries({ state: 'cancelled' }));
    expect(await cancelSeriesByKey({ sub: SUB, petId: PET, seriesId: SERIES, now: NOW })).toBe(
      'skipped',
    );
  });

  it('[CL-19] trip delete cancels the active series of the trip only (sourceTripId)', async () => {
    const out = await cancelTripSeries({ sub: SUB, tripId: TRIP, petIds: [PET], now: NOW });
    expect(out).toEqual({ cancelledSeries: 1 });
    expect(seriesCancelled()).toHaveLength(1);
    ddb.resetHistory();
    const none = await cancelTripSeries({
      sub: SUB,
      tripId: '01JDZ2B3C4D5E6F7G8H9J0K1M9',
      petIds: [PET],
      now: NOW,
    });
    expect(none).toEqual({ cancelledSeries: 0 });
    expect(updates()).toHaveLength(0);
  });
});
