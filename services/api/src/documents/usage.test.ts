// Tests of the storage usage (006-I, CL-08) [FR-120] [NFR-034].
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { SUB } from './test-helpers.ts';
import { getStorageUsage } from './usage.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
beforeEach(() => {
  ddb.reset();
  resetAppLimitsCache();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('[FR-120] usage', () => {
  it('[FR-120] answers the counter and the default 500 MB quota', async () => {
    ddb
      .on(GetCommand)
      .callsFake((input: { Key: { SK: string } }) =>
        input.Key.SK === 'COUNTERS' ? { Item: { storageBytesUsed: 123 } } : {},
      );
    await expect(getStorageUsage(SUB)).resolves.toEqual({
      usedBytes: 123,
      quotaBytes: 524_288_000,
    });
    expect(
      ddb.commandCalls(GetCommand).find((c) => c.args[0].input.Key!.SK === 'COUNTERS')!.args[0]
        .input.ConsistentRead,
    ).toBe(false);
  });

  it('[FR-120] a new account has used 0 bytes, the operator quota is honoured, drift never shows a negative usage', async () => {
    ddb
      .on(GetCommand)
      .callsFake((input: { Key: { SK: string } }) =>
        input.Key.SK === 'COUNTERS'
          ? { Item: { storageBytesUsed: -5 } }
          : { Item: { storageQuotaBytes: 1000 } },
      );
    await expect(getStorageUsage(SUB)).resolves.toEqual({ usedBytes: 0, quotaBytes: 1000 });
  });
});
