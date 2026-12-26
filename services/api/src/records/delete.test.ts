// Tests of the record deletion (005-B; CL-14, CL-15) [FR-082] [FR-213] [NFR-034].
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { deleteRecord } from './delete.ts';
import {
  NOW,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SERIES,
  SUB,
  conditionFailed,
  makeOcc,
  makeRecord,
  makeSeries,
  seed,
  seedRecord,
  setupDb,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const run = (over: { reminders?: 'cancel' | 'keep'; version?: number; sub?: string } = {}) =>
  deleteRecord({
    sub: over.sub ?? SUB,
    petId: PET,
    recordId: RECORD_ID,
    expectedVersion: over.version ?? 1,
    reminders: over.reminders,
    now: NOW,
  });

const deletes = () =>
  ddb.commandCalls(DeleteCommand).map((c) => c.args[0].input.Key as { SK: string });
const recordDeleted = () => deletes().some((k) => k.SK === `REC#${RECORD_ID}`);
const callIndex = (match: (name: string, input: Record<string, unknown>) => boolean): number =>
  ddb
    .calls()
    .findIndex((c) =>
      match(c.args[0].constructor.name, (c.args[0] as { input: Record<string, unknown> }).input),
    );

let db: Db;
const withRecord = (over: Record<string, unknown> = {}) => seedRecord(ddb, makeRecord(over));

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  db = setupDb(ddb);
});

describe('record without a linked series', () => {
  it('[FR-082] deletes the record with the version condition and answers deleted', async () => {
    withRecord();
    expect(await run()).toEqual({ status: 'deleted' });
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` },
      ExpressionAttributeValues: { ':sub': SUB, ':expected': 1 },
    });
  });

  it('[FR-082] a series that was never created is read as "no reminder": no choice is asked', async () => {
    withRecord({ reminderSeriesId: SERIES });
    expect(await run()).toEqual({ status: 'deleted' });
  });
});

describe('active user-managed series (booster, recurrence)', () => {
  beforeEach(() => {
    withRecord({ reminderSeriesId: SERIES });
    seed(db, makeSeries({ sourceRecordId: RECORD_ID }), makeOcc(1));
  });

  it('[FR-082] the choice is required and nothing is written without it', async () => {
    await expect(run()).rejects.toMatchObject({
      details: { issues: [{ path: ['query', 'reminders'], code: 'reminders_choice_required' }] },
    });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-082] reminders=cancel cancels the series, detaches it, and deletes the record LAST', async () => {
    await run({ reminders: 'cancel' });
    const cancelIdx = callIndex(
      (n, i) =>
        n === 'UpdateCommand' &&
        JSON.stringify(i.ExpressionAttributeValues).includes('"cancelled"'),
    );
    const detachIdx = callIndex(
      (n, i) => n === 'UpdateCommand' && String(i.UpdateExpression) === 'REMOVE #sourceRecordId',
    );
    const recordIdx = callIndex(
      (n, i) => n === 'DeleteCommand' && (i.Key as { SK: string }).SK === `REC#${RECORD_ID}`,
    );
    expect(cancelIdx).toBeGreaterThanOrEqual(0);
    expect(detachIdx).toBeGreaterThan(cancelIdx);
    expect(recordIdx).toBeGreaterThan(detachIdx);
  });

  it('[FR-082] reminders=keep keeps the series and removes its link to the record (OQ-11)', async () => {
    await run({ reminders: 'keep' });
    const cancelIdx = callIndex(
      (n, i) =>
        n === 'UpdateCommand' &&
        JSON.stringify(i.ExpressionAttributeValues).includes('"cancelled"'),
    );
    expect(cancelIdx).toBe(-1);
    const detach = ddb
      .commandCalls(UpdateCommand)
      .find((c) => c.args[0].input.UpdateExpression === 'REMOVE #sourceRecordId')!;
    expect(detach.args[0].input).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `RSER#${SERIES}` },
      ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub',
    });
    expect(recordDeleted()).toBe(true);
  });

  it('[FR-082] a series that is already cancelled or ended needs no choice, only the detach', async () => {
    db.series[SERIES] = makeSeries({ state: 'cancelled', sourceRecordId: RECORD_ID });
    expect(await run()).toEqual({ status: 'deleted' });
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .some((c) => c.args[0].input.UpdateExpression === 'REMOVE #sourceRecordId'),
    ).toBe(true);
    expect(recordDeleted()).toBe(true);
  });

  it('[NFR-034] a series that was detached already (ConditionalCheckFailed) does not stop the delete', async () => {
    ddb
      .on(UpdateCommand, { UpdateExpression: 'REMOVE #sourceRecordId' })
      .rejects(conditionFailed());
    expect(await run({ reminders: 'keep' })).toEqual({ status: 'deleted' });
  });
});

describe('record-managed series (dose, appointment)', () => {
  beforeEach(() => {
    withRecord({ category: 'medication', doseSeriesId: SERIES, attributes: { medication: 'X' } });
    seed(
      db,
      makeSeries({
        kind: 'dose',
        managedBy: 'record',
        sourceRecordId: RECORD_ID,
        category: 'medication',
      }),
      makeOcc(4),
    );
  });

  it('[FR-071] is always deleted with the record (internal delete), no choice asked, record last', async () => {
    expect(await run()).toEqual({ status: 'deleted' });
    const keys = deletes().map((k) => k.SK);
    expect(keys).toContain(`RSER#${SERIES}`);
    expect(keys.at(-1)).toBe(`REC#${RECORD_ID}`);
  });

  it('[FR-071] a large course answers deleting and the record stays for the retry (CL-14)', async () => {
    for (let seq = 5; seq <= 1100; seq += 1) seed(db, db.series[SERIES]!, makeOcc(seq));
    expect(await run()).toEqual({ status: 'deleting' });
    expect(recordDeleted()).toBe(false);
  });
});

describe('guards (CL-01, CL-15)', () => {
  it('[FR-213] a stale If-Match answers 409 with the current record and writes nothing', async () => {
    withRecord();
    const err = await run({ version: 4 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { recordId: RECORD_ID, version: 1 },
    });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('[FR-213] a version lost at the final delete answers 409 with the ALL_OLD item', async () => {
    withRecord();
    ddb.on(DeleteCommand).rejects(conditionFailed({ ...makeRecord(), version: 2, notes: 'moved' }));
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).details).toMatchObject({
      current: { version: 2, notes: 'moved' },
    });
  });

  it('[NFR-010] a record of another owner or a missing one is 404', async () => {
    withRecord();
    await expect(run({ sub: OTHER_SUB })).rejects.toBeInstanceOf(NotFoundError);
    ddb.reset();
    setupDb(ddb);
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[US-022] an archived pet is read-only', async () => {
    setupDb(ddb, { status: 'deceased', records: [makeRecord()] });
    await expect(run()).rejects.toBeInstanceOf(ResourceReadOnlyError);
  });
});
