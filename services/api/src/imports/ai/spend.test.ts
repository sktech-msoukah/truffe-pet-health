import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  isSpendGuardReached,
  monthOf,
  readSpentMicroUsd,
  recordSpend,
  resetSpendCache,
  spendExpiresAt,
} from './spend.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const base = { client: ddb as unknown as DynamoDBDocumentClient, tableName: 'T' };
const MONTH = '2026-12';

beforeEach(() => {
  ddb.reset();
  resetSpendCache();
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('[NFR-031] spend guard', () => {
  it('guard reached at the limit (eventual read, no ConsistentRead)', async () => {
    ddb.on(GetCommand).resolves({ Item: { spentMicroUsd: 250_000 } });
    expect(await isSpendGuardReached(MONTH, 250_000, base)).toBe(true);
    expect(ddb.commandCalls(GetCommand)[0]?.args[0].input.ConsistentRead).toBe(false);
  });
  it('guard open below the limit and when the item does not exist', async () => {
    ddb.on(GetCommand).resolves({});
    expect(await isSpendGuardReached(MONTH, 250_000, base)).toBe(false);
  });
  it('caches the read 60 s', async () => {
    ddb.on(GetCommand).resolves({ Item: { spentMicroUsd: 1 } });
    await readSpentMicroUsd(MONTH, { ...base, now: () => 1_000 });
    await readSpentMicroUsd(MONTH, { ...base, now: () => 60_999 });
    expect(ddb.commandCalls(GetCommand)).toHaveLength(1);
    await readSpentMicroUsd(MONTH, { ...base, now: () => 61_001 });
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
  });
});

describe('[NFR-027] spend record', () => {
  it('one ADD with flat per-model attributes and a TTL', async () => {
    ddb.on(UpdateCommand).resolves({});
    const wrote = await recordSpend(
      { month: MONTH, modelId: 'eu.amazon.nova-lite-v1:0', costMicroUsd: 120, pagesBilled: 3 },
      { ...base, now: () => Date.parse('2026-12-26T10:00:00Z') },
    );
    expect(wrote).toBe(true);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.Key).toEqual({ PK: 'AISPEND#2026-12', SK: 'TOTAL' });
    expect(input.ExpressionAttributeNames).toMatchObject({
      '#mUsd': 'usd:eu.amazon.nova-lite-v1:0',
      '#mPages': 'pages:eu.amazon.nova-lite-v1:0',
    });
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':c': 120,
      ':n': 3,
      ':exp': spendExpiresAt(MONTH),
    });
    expect(input.UpdateExpression).toContain('if_not_exists(#expiresAt');
  });
  it('skips the write when no page was billed (fake extractor)', async () => {
    expect(
      await recordSpend({ month: MONTH, modelId: 'm', costMicroUsd: 0, pagesBilled: 0 }, base),
    ).toBe(false);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });
  it('month helpers', () => {
    expect(monthOf(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12');
    expect(spendExpiresAt('2026-12')).toBe(Math.floor(Date.UTC(2027, 0, 1) / 1000) + 400 * 86_400);
  });
});
