// Tests of the pet purge unit `documents` (006-S; CL-12; T002 F-09) [FR-055] [FR-118] [NFR-020] [NFR-034].
/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers and untyped mock inputs */
import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';
import {
  DynamoDBDocumentClient,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import type { PetPurgeEvent } from '../pets/pet-purge-worker.ts';
import type { PurgeCtx } from '../platform/partition-purge.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  DOC,
  DOC2,
  NOW,
  PET,
  PET2,
  REC,
  SUB,
  canceled,
  docItem,
  profile,
  serve,
} from './test-helpers.ts';
import {
  DOCUMENT_PURGE_UNIT_MARKER,
  purgeDocumentsUnit,
  registerDocumentPurgeUnit,
} from './pet-purge-unit.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
afterEach(() => expectAllCommandsSafe(ddb));

let clock = NOW.getTime();
const ctx = (): PurgeCtx => ({
  deadline: NOW.getTime() + 45_000,
  nowMs: () => clock,
  sleep: () => Promise.resolve(),
  s3: new S3Client({}),
  deleted: 0,
});
const event = (cursor?: string): PetPurgeEvent => ({
  sub: SUB,
  petId: PET,
  unit: 'documents',
  ...(cursor && { cursor }),
});
const pdoc = (docId: string) => ({ PK: `PET#${PET}`, SK: `PDOC#${docId}` });
const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const FAIL = { code: 'ConditionalCheckFailed' };

beforeEach(() => {
  ddb.reset();
  s3.reset();
  clock = NOW.getTime();
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  serve(ddb, [profile()]);
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [] });
  s3.on(DeleteObjectsCommand).resolves({});
});

describe('[FR-055] registration', () => {
  it('[FR-055] registers the documents unit through the 003 registry and returns the bundle marker', () => {
    const register = vi.fn().mockReturnValue(() => undefined);
    expect(registerDocumentPurgeUnit(register)).toBe('documents.pet-purge-unit');
    expect(DOCUMENT_PURGE_UNIT_MARKER).toBe('documents.pet-purge-unit');
    expect(register).toHaveBeenCalledWith('documents', purgeDocumentsUnit);
  });
});

describe('[FR-055] pet purge of documents (006-S)', () => {
  it('[FR-055] a pet without document is done after one strongly consistent query of the PDOC# prefix', async () => {
    await expect(purgeDocumentsUnit(ctx(), event())).resolves.toEqual({ done: true });
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
      ConsistentRead: true,
      ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':prefix': 'PDOC#' },
    });
  });

  it('[FR-055] a document only on this pet is deleted with its files and its usage released (a)', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET] })]);
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC)] });
    const c = ctx();
    await expect(purgeDocumentsUnit(c, event())).resolves.toEqual({ done: true });
    const all = txs();
    expect(all).toHaveLength(2);
    expect(all[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':deleting': 'deleting',
      ':objects': 'objects',
      ':v': 3,
    });
    expect(all[0]![0]!.Update!.ConditionExpression).toContain('#status = :available');
    // [NFR-020] [CL-29] (T003 F-10) the transition also sets the DOCDELETE keys
    expect(all[0]![0]!.Update!.UpdateExpression).toContain('#g2pk = :g2pk');
    expect(all[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':g2pk': 'DOCDELETE',
      ':g2sk': expect.stringContaining(`#${SUB}#${DOC}`) as unknown,
    });
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(1);
    expect(all[1]![0]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: `DOC#${DOC}` });
    expect(all[1]![1]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':bytes': -1500,
      ':docs': -1,
    });
    expect(c.deleted).toBe(1);
  });

  it('[FR-055] a document shared with another pet loses this pet and its links count, keeps its files (b)', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET, PET2], linkCount: 3 })]);
    ddb
      .on(QueryCommand)
      .callsFake((i: { ExpressionAttributeValues: Record<string, string> }) =>
        i.ExpressionAttributeValues[':prefix'] === 'PDOC#'
          ? { Items: [pdoc(DOC)] }
          : { Items: [{ SK: `LINK#DOC#${DOC}#REC#${REC}` }, { SK: `LINK#DOC#${DOC}#REC#R2` }] },
      );
    await purgeDocumentsUnit(ctx(), event());
    const [tx] = txs();
    expect(tx).toHaveLength(2);
    expect(tx![0]!.Update).toMatchObject({
      ExpressionAttributeValues: expect.objectContaining({
        ':remaining': [PET2],
        ':v': 3,
        ':minusN': -2,
      }),
    });
    expect(tx![0]!.Update!.UpdateExpression).toContain('ADD #version :one');
    expect(tx![1]!.Delete!.Key).toEqual({ PK: `PET#${PET}`, SK: `PDOC#${DOC}` });
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it('[NFR-034] a lost version on a shared document re-reads and retries', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET, PET2] })]);
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC)] });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(canceled([FAIL, { code: 'None' }]))
      .resolves({});
    await purgeDocumentsUnit(ctx(), event());
    expect(txs()).toHaveLength(2);
  });

  it('[FR-118] a document already deleting is finished from its step (c)', async () => {
    serve(ddb, [profile(), docItem({ status: 'deleting', deleteStep: 'item', petIds: [PET] })]);
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC)] });
    await purgeDocumentsUnit(ctx(), event());
    expect(txs()).toHaveLength(1);
    expect(txs()[0]![0]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: `DOC#${DOC}` });
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it('[FR-055] pending, rejected, missing and foreign documents are left alone (d)', async () => {
    serve(ddb, [
      profile(),
      docItem({ status: 'rejected' }),
      docItem({ SK: `DOC#${DOC2}`, docId: DOC2, ownerId: 'someone-else' }),
    ]);
    ddb
      .on(QueryCommand)
      .resolves({ Items: [pdoc(DOC), pdoc(DOC2), pdoc('GONEGONEGONEGONEGONEGONEG')] });
    await expect(purgeDocumentsUnit(ctx(), event())).resolves.toEqual({ done: true });
    expect(txs()).toHaveLength(0);
  });

  it('[NFR-029] the budget ends the invocation with the key of the last finished document, the next one continues after it', async () => {
    serve(ddb, [
      profile(),
      docItem({ petIds: [PET] }),
      docItem({ SK: `DOC#${DOC2}`, docId: DOC2, petIds: [PET] }),
    ]);
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [pdoc(DOC), pdoc(DOC2)], LastEvaluatedKey: pdoc(DOC2) });
    ddb.on(TransactWriteCommand).callsFake((input: { TransactItems: { Delete?: unknown }[] }) => {
      if (input.TransactItems[0]!.Delete !== undefined) clock += 60_000; // the final delete of the first document spent the budget
      return {};
    });
    const first = await purgeDocumentsUnit(ctx(), event());
    expect(first.done).toBe(false);
    expect(JSON.parse(Buffer.from(first.cursor!, 'base64url').toString())).toEqual(pdoc(DOC));
    clock = NOW.getTime();
    ddb.on(TransactWriteCommand).resolves({});
    ddb.on(QueryCommand).resolves({ Items: [pdoc(DOC2)] });
    await expect(purgeDocumentsUnit(ctx(), event(first.cursor))).resolves.toEqual({ done: true });
    expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.ExclusiveStartKey).toEqual(pdoc(DOC));
  });

  it('[FR-055] (fix R-13) after the PDOC# pass the unit queries the owner DOC# partition for deleting documents of the pet and resumes them', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET], status: 'deleting', deleteStep: 'objects' })]);
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [] })
      .resolvesOnce({ Items: [{ PK: `USER#${SUB}`, SK: `DOC#${DOC}` }] });
    await expect(purgeDocumentsUnit(ctx(), event())).resolves.toEqual({ done: true });
    const second = ddb.commandCalls(QueryCommand)[1]!.args[0].input;
    expect(second).toMatchObject({
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
      FilterExpression: '#status = :deleting AND contains(#petIds, :pet)',
      ExpressionAttributeValues: {
        ':pk': `USER#${SUB}`,
        ':prefix': 'DOC#',
        ':deleting': 'deleting',
        ':pet': PET,
      },
      ConsistentRead: true,
    });
    expect(second.IndexName).toBeUndefined();
    expect(txs().some((t) => t[0]!.Delete?.Key?.SK === `DOC#${DOC}`)).toBe(true);
  });

  it('[NFR-029] (fix R-13) a cursor with the deleting phase skips the PDOC# pass and continues after its key', async () => {
    const key = { PK: `USER#${SUB}`, SK: `DOC#${DOC}` };
    const cursor = Buffer.from(JSON.stringify({ phase: 'deleting', key })).toString('base64url');
    await expect(purgeDocumentsUnit(ctx(), event(cursor))).resolves.toEqual({ done: true });
    const calls = ddb.commandCalls(QueryCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.ExclusiveStartKey).toEqual(key);
  });

  it('[NFR-010] a cursor of another pet is ignored (the unit starts from the beginning)', async () => {
    const foreign = Buffer.from(JSON.stringify({ PK: `PET#${PET2}`, SK: `PDOC#${DOC}` })).toString(
      'base64url',
    );
    await purgeDocumentsUnit(ctx(), event(foreign));
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExclusiveStartKey).toBeUndefined();
  });
});
