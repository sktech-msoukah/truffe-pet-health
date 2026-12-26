import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAppLimits, resetAppLimitsCache, withFreshLimit } from './app-config.ts';
import { resetDocClient } from './ddb.ts';

const ddb = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  resetAppLimitsCache();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => vi.useRealTimers());

describe('[FR-057] [FR-060] app-config', () => {
  it('[FR-057] defaults 20 and 1000 when the item is absent', async () => {
    ddb.on(GetCommand).resolves({});
    await expect(getAppLimits()).resolves.toEqual({
      maxActivePets: 20,
      maxWeightEntriesPerPet: 1000,
      storageQuotaBytes: 524_288_000,
    });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.Key).toEqual({
      PK: 'CONFIG#app',
      SK: 'CURRENT',
    });
  });

  it('[FR-057] ignores invalid attributes', async () => {
    ddb.on(GetCommand).resolves({ Item: { maxActivePets: -3, maxWeightEntriesPerPet: 'x' } });
    await expect(getAppLimits()).resolves.toEqual({
      maxActivePets: 20,
      maxWeightEntriesPerPet: 1000,
      storageQuotaBytes: 524_288_000,
    });
  });

  it('[FR-057] caches 60 s, then re-reads; fresh bypasses', async () => {
    vi.useFakeTimers();
    ddb.on(GetCommand).resolves({ Item: { maxActivePets: 25 } });
    await getAppLimits();
    await getAppLimits();
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1);
    await getAppLimits({ fresh: true });
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
    vi.advanceTimersByTime(61_000);
    await getAppLimits();
    expect(ddb.commandCalls(GetCommand)).toHaveLength(3);
  });

  it('[FR-057] a raised limit is seen before refusing', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({ Item: { maxActivePets: 20 } })
      .resolves({ Item: { maxActivePets: 30 } });
    await getAppLimits(); // cached 20
    const result = await withFreshLimit((l) => 20 < l.maxActivePets);
    expect(result.allowed).toBe(true);
    expect(result.limits.maxActivePets).toBe(30);
    expect((await getAppLimits()).maxActivePets).toBe(30);
  });

  it('[FR-057] refuses only after the fresh re-read still says no', async () => {
    ddb.on(GetCommand).resolves({ Item: { maxActivePets: 20 } });
    const result = await withFreshLimit((l) => 20 < l.maxActivePets);
    expect(result).toEqual({
      allowed: false,
      limits: { maxActivePets: 20, maxWeightEntriesPerPet: 1000, storageQuotaBytes: 524_288_000 },
    });
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
  });

  it('[FR-060] an allowed check does not re-read', async () => {
    ddb.on(GetCommand).resolves({});
    const result = await withFreshLimit(() => true);
    expect(result.allowed).toBe(true);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1);
  });

  it('[FR-120] storageQuotaBytes defaults to 524,288,000 and reads a positive integer', async () => {
    ddb.on(GetCommand).resolvesOnce({ Item: { storageQuotaBytes: 'big' } });
    expect((await getAppLimits()).storageQuotaBytes).toBe(524_288_000);
    ddb.on(GetCommand).resolves({ Item: { storageQuotaBytes: 1_000_000 } });
    expect((await getAppLimits({ fresh: true })).storageQuotaBytes).toBe(1_000_000);
  });

  it('[FR-120] a raised quota is seen before refusing a storage request', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({ Item: { storageQuotaBytes: 100 } })
      .resolves({ Item: { storageQuotaBytes: 500 } });
    const result = await withFreshLimit((l) => 300 <= l.storageQuotaBytes);
    expect(result.allowed).toBe(true);
    expect(result.limits.storageQuotaBytes).toBe(500);
  });
});
