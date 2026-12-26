// Tests of the record repository (data-model 005-A, AP-13 refined) [FR-062] [FR-082] [FR-213] [NFR-034].
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  OTHER_SUB,
  PET,
  RECORD_ID,
  SUB,
  cancelled,
  conditionFailed,
  makeRecord,
  setupDb,
  wire,
} from './test-helpers.ts';
import {
  RecordVersionConflict,
  buildRecordItem,
  deleteRecordItem,
  getOwnedRecordItem,
  listRabiesVaccinations,
  putRecord,
  readRecordOwnerContext,
  recordKeys,
  searchTextOf,
  updateRecordItem,
} from './repository.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setupDb(ddb);
});

const OK = { Code: 'None' };
const FAILED = { Code: 'ConditionalCheckFailed' };

describe('keys and items (005-A)', () => {
  it('[FR-080] derives the table and LSI keys from the date and the category', () => {
    expect(recordKeys(PET, RECORD_ID, 'vaccination', '2026-03-01')).toEqual({
      PK: `PET#${PET}`,
      SK: `REC#${RECORD_ID}`,
      LSI1SK: `REC#2026-03-01#${RECORD_ID}`,
      LSI2SK: `REC#vaccination#2026-03-01#${RECORD_ID}`,
    });
  });

  it('[FR-062] builds a version 1 item with origin manual and the normalised search text', () => {
    const item = makeRecord({ attributes: { product: 'Nobivac DHPPi', notes: 'Stérilisation' } });
    expect(item).toMatchObject({
      entityType: 'HealthRecord',
      ownerId: SUB,
      petId: PET,
      category: 'vaccination',
      origin: 'manual',
      version: 1,
      searchText: 'nobivac dhppi dr martin sterilisation',
    });
  });

  it('[FR-080] T002 A1: no searchText attribute when nothing is searchable (never an empty string)', () => {
    const item = buildRecordItem({
      sub: SUB,
      petId: PET,
      recordId: RECORD_ID,
      category: 'vaccination',
      date: '2026-03-01',
      attributes: { valences: ['rabies'], isRabies: true },
      now: '2026-12-24T10:00:00.000Z',
    });
    expect('searchText' in item).toBe(false);
    expect(searchTextOf({ valences: ['rabies'] })).toBeUndefined();
  });
});

describe('readRecordOwnerContext', () => {
  it('[NFR-023] reads the zone and the account language through placeholders', async () => {
    const ctx = await readRecordOwnerContext(SUB);
    expect(ctx).toEqual({ timeZone: 'Europe/Paris', language: 'en' });
    const [call] = ddb.commandCalls(GetCommand);
    expect(call!.args[0].input.ExpressionAttributeNames).toEqual({
      '#tz': 'timeZone',
      '#lang': 'language',
    });
  });

  it('[NFR-023] falls back to the default language and zone', async () => {
    ddb.reset();
    ddb.on(GetCommand).resolves({ Item: { language: 'de', timeZone: 'Nowhere/Land' } });
    expect(await readRecordOwnerContext(SUB)).toEqual({
      timeZone: 'Europe/Paris',
      language: 'fr',
    });
  });
});

describe('getOwnedRecordItem (CL-01)', () => {
  it('[NFR-010] returns the record of the owner', async () => {
    const item = makeRecord();
    ddb
      .on(GetCommand, { Key: { PK: item.PK as string, SK: item.SK as string } })
      .resolves({ Item: item });
    expect(await getOwnedRecordItem(SUB, PET, RECORD_ID)).toBe(item);
    expect(ddb.commandCalls(GetCommand).at(-1)!.args[0].input.ConsistentRead).toBe(true);
  });

  it('[NFR-010] 404 for a missing record and for another owner (no oracle)', async () => {
    await expect(getOwnedRecordItem(SUB, PET, RECORD_ID)).rejects.toBeInstanceOf(NotFoundError);
    const item = makeRecord();
    ddb
      .on(GetCommand, { Key: { PK: item.PK as string, SK: item.SK as string } })
      .resolves({ Item: item });
    await expect(getOwnedRecordItem(OTHER_SUB, PET, RECORD_ID)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('putRecord (005-A step 1)', () => {
  it('[FR-062] checks the pet META and puts the record only if absent, both with ALL_OLD', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const item = makeRecord();
    expect(await putRecord({ sub: SUB, petId: PET, item })).toEqual({ replay: false });
    const [call] = ddb.commandCalls(TransactWriteCommand);
    const [check, put] = call!.args[0].input.TransactItems!;
    expect(check!.ConditionCheck).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: 'META' },
      ConditionExpression: '#ownerId = :sub AND #status = :active',
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    });
    expect(put!.Put).toMatchObject({
      Item: item,
      ConditionExpression: 'attribute_not_exists(PK)',
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    });
  });

  it('[NFR-034] a record of the same owner is a replay and wins over the META reason', async () => {
    const item = makeRecord();
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          FAILED,
          { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: SUB, recordId: RECORD_ID }) },
        ]),
      );
    const result = await putRecord({ sub: SUB, petId: PET, item });
    expect(result).toMatchObject({ replay: true, item: { recordId: RECORD_ID, ownerId: SUB } });
  });

  it('[NFR-010] a record of another owner is 404', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([OK, { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: OTHER_SUB }) }]),
      );
    await expect(putRecord({ sub: SUB, petId: PET, item: makeRecord() })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('[US-022] a META check that fails is 404 (other owner, deleting) or 409 pet_not_active', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: OTHER_SUB, status: 'active' }) },
          OK,
        ]),
      )
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: SUB, status: 'deleting' }) },
          OK,
        ]),
      )
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: SUB, status: 'deceased' }) },
          OK,
        ]),
      );
    const put = () => putRecord({ sub: SUB, petId: PET, item: makeRecord() });
    await expect(put()).rejects.toBeInstanceOf(NotFoundError);
    await expect(put()).rejects.toBeInstanceOf(NotFoundError);
    await expect(put()).rejects.toMatchObject({
      constructor: ResourceReadOnlyError,
      details: { reason: 'pet_not_active' },
    });
  });

  it('[NFR-034] a transaction conflict is retried then answers 503, never 404 or 409', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([{ Code: 'TransactionConflict' }, OK]));
    await expect(putRecord({ sub: SUB, petId: PET, item: makeRecord() })).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
  });
});

describe('updateRecordItem (AP-13 refined)', () => {
  it('[FR-213] sets through placeholders with the version and owner conditions, ALL_NEW', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { version: 2 } });
    const out = await updateRecordItem({
      sub: SUB,
      petId: PET,
      recordId: RECORD_ID,
      expectedVersion: 1,
      set: { date: '2026-04-01', LSI1SK: 'REC#x', notes: 'a' },
      remove: ['validUntil'],
      now: '2026-12-24T10:00:00.000Z',
    });
    expect(out).toEqual({ version: 2 });
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` },
      ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #version = :expected',
      ReturnValues: 'ALL_NEW',
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
    });
    expect(input.UpdateExpression).toBe(
      'SET #version = #version + :one, #updatedAt = :now, #f0 = :f0, #f1 = :f1, #f2 = :f2 REMOVE #f3',
    );
    expect(input.ExpressionAttributeNames).toMatchObject({ '#f0': 'date', '#f3': 'validUntil' });
  });

  it('[FR-213] a stale version raises the conflict carrying the current item', async () => {
    ddb
      .on(UpdateCommand)
      .rejects(conditionFailed({ ownerId: SUB, version: 3, recordId: RECORD_ID }));
    const err = await updateRecordItem({
      sub: SUB,
      petId: PET,
      recordId: RECORD_ID,
      expectedVersion: 1,
      set: { notes: 'x' },
      now: '2026-12-24T10:00:00.000Z',
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RecordVersionConflict);
    expect((err as RecordVersionConflict).current).toMatchObject({ version: 3 });
  });

  it('[NFR-010] no item or another owner behind a failed condition is 404', async () => {
    ddb
      .on(UpdateCommand)
      .rejectsOnce(conditionFailed())
      .rejectsOnce(conditionFailed({ ownerId: OTHER_SUB, version: 1 }));
    const run = () =>
      updateRecordItem({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        expectedVersion: 1,
        set: { notes: 'x' },
        now: '2026-12-24T10:00:00.000Z',
      });
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[NFR-034] any other error is rethrown untouched', async () => {
    ddb.on(UpdateCommand).rejects(new Error('boom'));
    await expect(
      updateRecordItem({
        sub: SUB,
        petId: PET,
        recordId: RECORD_ID,
        expectedVersion: 1,
        set: { notes: 'x' },
        now: '2026-12-24T10:00:00.000Z',
      }),
    ).rejects.toThrow('boom');
  });
});

describe('deleteRecordItem (CL-14)', () => {
  it('[FR-082] deletes with the owner and version conditions', async () => {
    ddb.on(DeleteCommand).resolves({});
    await deleteRecordItem({ sub: SUB, petId: PET, recordId: RECORD_ID, expectedVersion: 2 });
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input).toMatchObject({
      Key: { PK: `PET#${PET}`, SK: `REC#${RECORD_ID}` },
      ConditionExpression:
        'attribute_exists(PK) AND #ownerId = :sub AND #version = :expected AND (attribute_not_exists(#docLinkCount) OR #docLinkCount <= :zero)',
      ExpressionAttributeValues: { ':sub': SUB, ':expected': 2, ':zero': 0 },
    });
  });

  it('[FR-213] a stale version is the conflict, a missing item is 404', async () => {
    ddb
      .on(DeleteCommand)
      .rejectsOnce(conditionFailed({ ownerId: SUB, version: 5 }))
      .rejectsOnce(conditionFailed());
    const run = () =>
      deleteRecordItem({ sub: SUB, petId: PET, recordId: RECORD_ID, expectedVersion: 2 });
    await expect(run()).rejects.toBeInstanceOf(RecordVersionConflict);
    await expect(run()).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('listRabiesVaccinations (FR-063)', () => {
  it('[FR-063] queries LSI2 REC#vaccination# filtered on isRabies, consistent, with placeholders', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({
        Items: [{ recordId: 'A', date: '2025-01-01', validUntil: '2026-01-01' }],
        LastEvaluatedKey: { PK: 'p' },
      })
      .resolvesOnce({ Items: [{ recordId: 'B', date: '2026-01-02' }] });
    const rows = await listRabiesVaccinations(PET);
    expect(rows).toEqual([
      { recordId: 'A', date: '2025-01-01', validUntil: '2026-01-01' },
      { recordId: 'B', date: '2026-01-02', validUntil: undefined },
    ]);
    const first = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(first).toMatchObject({
      IndexName: 'LSI2',
      KeyConditionExpression: 'PK = :pk AND begins_with(LSI2SK, :prefix)',
      FilterExpression: '#isRabies = :true',
      ConsistentRead: true,
      ExpressionAttributeValues: {
        ':pk': `PET#${PET}`,
        ':prefix': 'REC#vaccination#',
        ':true': true,
      },
    });
    expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.ExclusiveStartKey).toEqual({ PK: 'p' });
  });
});
