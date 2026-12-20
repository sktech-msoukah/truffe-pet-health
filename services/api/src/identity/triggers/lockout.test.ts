// Tests of lockout.ts (data-model.md §2.2) [FR-008] [US-003] [NFR-011].
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { decideLockout, isLocked, registerAttempt } from './lockout.ts';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' }));
const ddb = mockClient(client);
const NOW = new Date('2026-12-20T09:10:00.000Z');
const KEY = keys.signInLockout('5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60');
const deps = { client, tableName: 'main', now: () => NOW };
const condFail = () => new ConditionalCheckFailedException({ message: 'x', $metadata: {} });
const inputs = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);

beforeEach(() => ddb.reset());

describe('decideLockout', () => {
  it('[FR-008] allows attempts 1 to 4 without locking', () => {
    for (const n of [1, 2, 3, 4])
      expect(decideLockout({ failedAttempts: n }, NOW)).toEqual({ allow: true, lock: false });
  });
  it('[FR-008] allows the 5th attempt and locks', () => {
    expect(decideLockout({ failedAttempts: 5 }, NOW)).toEqual({ allow: true, lock: true });
  });
  it('[US-003] denies the 6th attempt', () => {
    expect(decideLockout({ failedAttempts: 6 }, NOW)).toEqual({ allow: false, lock: true });
  });
  it('[FR-008] denies while lockedUntil is in the future, not once past', () => {
    expect(isLocked('2026-12-20T09:25:00.000Z', NOW)).toBe(true);
    expect(isLocked('2026-12-20T09:10:00.000Z', NOW)).toBe(false);
    expect(isLocked(undefined, NOW)).toBe(false);
    expect(
      decideLockout({ failedAttempts: 5, lockedUntil: '2026-12-20T09:25:00.000Z' }, NOW).allow,
    ).toBe(false);
  });
});

describe('registerAttempt', () => {
  it('[FR-008] counts an attempt with one conditional UpdateItem and a 24 h TTL', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { failedAttempts: 2 } });
    expect(await registerAttempt(KEY, deps)).toEqual({ allowed: true, failedAttempts: 2 });
    expect(inputs()).toHaveLength(1);
    expect(inputs()[0]).toMatchObject({
      Key: KEY,
      ConditionExpression:
        'attribute_not_exists(lockedUntil) AND (attribute_not_exists(expiresAt) OR expiresAt > :nowSec)',
      ExpressionAttributeValues: { ':ttl': Math.floor(NOW.getTime() / 1000) + 86_400, ':one': 1 },
    });
  });

  it('[US-003] allows the 5th attempt and sets lockedUntil = now + 15 min', async () => {
    ddb
      .on(UpdateCommand)
      .resolvesOnce({ Attributes: { failedAttempts: 5 } })
      .resolvesOnce({});
    expect((await registerAttempt(KEY, deps)).allowed).toBe(true);
    expect(inputs()).toHaveLength(2);
    expect(inputs()[1]).toMatchObject({
      ConditionExpression: 'failedAttempts >= :limit AND attribute_not_exists(lockedUntil)',
      ExpressionAttributeValues: { ':until': '2026-12-20T09:25:00.000Z', ':limit': 5 },
    });
  });

  it('[US-003] denies the 6th attempt while locked, without writing', async () => {
    ddb.on(UpdateCommand).rejectsOnce(condFail()).rejectsOnce(condFail());
    expect(await registerAttempt(KEY, deps)).toMatchObject({ allowed: false });
    expect(inputs()).toHaveLength(2); // count refused, restart refused: no state change
  });

  it('[FR-008] restarts at 1 when the 15-minute lock has expired', async () => {
    ddb
      .on(UpdateCommand)
      .rejectsOnce(condFail())
      .resolvesOnce({ Attributes: { failedAttempts: 1 } });
    expect(await registerAttempt(KEY, deps)).toEqual({ allowed: true, failedAttempts: 1 });
    expect(inputs()[1]).toMatchObject({
      UpdateExpression: expect.stringContaining('REMOVE lockedUntil') as string,
      ConditionExpression: 'lockedUntil <= :now OR expiresAt <= :nowSec',
    });
  });

  it('[FR-008] [US-003] an item whose TTL passed restarts at 1 instead of keeping 4 old failures', async () => {
    const nowSec = Math.floor(NOW.getTime() / 1000);
    ddb
      .on(UpdateCommand)
      .rejectsOnce(condFail())
      .resolvesOnce({ Attributes: { failedAttempts: 1 } });
    expect(await registerAttempt(KEY, deps)).toEqual({ allowed: true, failedAttempts: 1 });
    expect(inputs()).toHaveLength(2); // no lock written
    expect(inputs()[0]?.ExpressionAttributeValues).toMatchObject({ ':nowSec': nowSec });
    expect(inputs()[1]).toMatchObject({
      ConditionExpression: 'lockedUntil <= :now OR expiresAt <= :nowSec',
      ExpressionAttributeValues: { ':one': 1, ':nowSec': nowSec },
    });
  });

  it('[NFR-011] concurrent attempts counted above the limit are denied and still lock', async () => {
    ddb
      .on(UpdateCommand)
      .resolvesOnce({ Attributes: { failedAttempts: 6 } })
      .rejectsOnce(condFail());
    expect((await registerAttempt(KEY, deps)).allowed).toBe(false); // lost race on lockedUntil is ignored
  });

  it('[NFR-011] concurrent attempts: exactly one is the 5th', async () => {
    let n = 0;
    ddb
      .on(UpdateCommand)
      .callsFake((input: { ExpressionAttributeValues: Record<string, unknown> }) =>
        input.ExpressionAttributeValues[':one'] === 1
          ? Promise.resolve({ Attributes: { failedAttempts: ++n } })
          : Promise.resolve({}),
      );
    const results = await Promise.all(Array.from({ length: 6 }, () => registerAttempt(KEY, deps)));
    expect(results.filter((r) => r.allowed)).toHaveLength(5);
    expect(results.filter((r) => !r.allowed)).toHaveLength(1);
  });

  it('[NFR-011] works for the unknown-user key identically', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { failedAttempts: 1 } });
    await registerAttempt(keys.unknownSignInLockout('ab12'.repeat(16)), deps);
    expect(inputs()[0]!.Key).toEqual({ PK: `LOCKOUT#${'ab12'.repeat(16)}`, SK: 'LOCKOUT' });
  });

  it('[NFR-011] propagates non-conditional DynamoDB errors', async () => {
    ddb.on(UpdateCommand).rejects(new Error('throttled'));
    await expect(registerAttempt(KEY, deps)).rejects.toThrow('throttled');
  });
});
