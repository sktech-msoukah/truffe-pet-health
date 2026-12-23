// Direct tests of the extracted purge helpers [FR-055] [FR-024].
import { DeleteObjectsCommand, ListObjectVersionsCommand, S3Client } from '@aws-sdk/client-s3';
import { BatchWriteCommand, DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDocClient } from './ddb.ts';
import {
  deleteKeys,
  deleteS3Prefix,
  errorName,
  expired,
  purgePartition,
  type PurgeCtx,
} from './partition-purge.ts';

const ddb = mockClient(getDocClient());
const s3Client = new S3Client({});
const s3 = mockClient(s3Client);

let clock: number;
const sleeps: number[] = [];
const makeCtx = (budget = 1_000_000): PurgeCtx => ({
  nowMs: () => clock,
  deadline: clock + budget,
  sleep: (ms) => {
    sleeps.push(ms);
    clock += ms;
    return Promise.resolve();
  },
  s3: s3Client,
  deleted: 0,
});
const key = (n: number) => ({ PK: 'PET#1', SK: `E#${String(n)}` });

beforeEach(() => {
  ddb.reset();
  s3.reset();
  clock = 0;
  sleeps.length = 0;
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.TABLE_NAME = 'main';
});

describe('[FR-055] errorName / expired', () => {
  it('reads the name of an error-like value', () => {
    expect(errorName(Object.assign(new Error('x'), { name: 'Boom' }))).toBe('Boom');
    expect(errorName('x')).toBeUndefined();
    expect(errorName(null)).toBeUndefined();
  });
  it('expires at the deadline', () => {
    const ctx = makeCtx(10);
    expect(expired(ctx)).toBe(false);
    clock = 10;
    expect(expired(ctx)).toBe(true);
  });
});

describe('[FR-055] deleteKeys', () => {
  it('retries UnprocessedItems with exponential backoff and counts deletions', async () => {
    const items = [key(1), key(2)];
    ddb
      .on(BatchWriteCommand)
      .resolvesOnce({ UnprocessedItems: { main: [{ DeleteRequest: { Key: items[1] } }] } })
      .resolvesOnce({ UnprocessedItems: { main: [{ DeleteRequest: { Key: items[1] } }] } })
      .resolves({});
    const ctx = makeCtx();
    expect(await deleteKeys(ctx, items)).toBe(true);
    expect(ctx.deleted).toBe(2);
    expect(sleeps).toEqual([50, 100]);
  });

  it('treats throttling errors like unprocessed items, rethrows others', async () => {
    ddb
      .on(BatchWriteCommand)
      .rejectsOnce(Object.assign(new Error('t'), { name: 'ThrottlingException' }))
      .resolves({});
    const ctx = makeCtx();
    expect(await deleteKeys(ctx, [key(1)])).toBe(true);
    expect(sleeps).toEqual([50]);

    ddb.reset();
    ddb.on(BatchWriteCommand).rejects(new Error('boom'));
    await expect(deleteKeys(makeCtx(), [key(1)])).rejects.toThrow('boom');
  });

  it('returns false when the budget runs out', async () => {
    ddb.on(BatchWriteCommand).resolves({
      UnprocessedItems: { main: [{ DeleteRequest: { Key: key(1) } }] },
    });
    clock = 0;
    expect(await deleteKeys(makeCtx(0), [key(1)])).toBe(false);
  });
});

describe('[FR-055] purgePartition', () => {
  it('deletes the other items first and lastSk last', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [key(1), { PK: 'PET#1', SK: 'META' }] })
      .resolvesOnce({ Items: [{ PK: 'PET#1', SK: 'META' }] });
    ddb.on(BatchWriteCommand).resolves({});
    ddb.on(DeleteCommand).resolves({});
    const ctx = makeCtx();
    expect(await purgePartition(ctx, 'PET#1', 'META')).toBe(true);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(1);
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({
      PK: 'PET#1',
      SK: 'META',
    });
    expect(ctx.deleted).toBe(2);
  });

  it('does nothing on an empty partition and honours skPrefix', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    const ctx = makeCtx();
    expect(await purgePartition(ctx, 'PET#1', 'META', { skPrefix: 'W#' })).toBe(true);
    const input = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(input.KeyConditionExpression).toContain('begins_with');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':p': 'W#' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(ctx.deleted).toBe(0);
  });

  it('returns false when the budget is already spent', async () => {
    expect(await purgePartition(makeCtx(0), 'PET#1', 'META')).toBe(false);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });
});

describe('[FR-055] deleteS3Prefix', () => {
  it('deletes versions and delete markers until the prefix is empty', async () => {
    s3.on(ListObjectVersionsCommand)
      .resolvesOnce({
        Versions: [{ Key: 'a', VersionId: '1' }],
        DeleteMarkers: [{ Key: 'b', VersionId: '2' }],
      })
      .resolves({});
    s3.on(DeleteObjectsCommand).resolves({});
    const ctx = makeCtx();
    expect(await deleteS3Prefix(ctx, 'bkt', 'photos/x/')).toBe(true);
    expect(s3.commandCalls(DeleteObjectsCommand)[0]!.args[0].input.Delete?.Objects).toEqual([
      { Key: 'a', VersionId: '1' },
      { Key: 'b', VersionId: '2' },
    ]);
    expect(ctx.deleted).toBe(2);
  });

  it('throws when DeleteObjects reports errors', async () => {
    s3.on(ListObjectVersionsCommand).resolves({ Versions: [{ Key: 'a', VersionId: '1' }] });
    s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'a' }] });
    await expect(deleteS3Prefix(makeCtx(), 'bkt', 'p/')).rejects.toThrow('S3 DeleteObjects failed');
  });

  it('returns false when the budget is spent', async () => {
    expect(await deleteS3Prefix(makeCtx(0), 'bkt', 'p/')).toBe(false);
  });
});
