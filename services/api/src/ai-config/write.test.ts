import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError, ServiceUnavailableError } from '../platform/errors.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { NOVA_2, NOVA_LITE, STAFF, testEnv } from './fixtures.test-helpers.ts';
import { resolveAiConfig } from './read.ts';
import { validateAiConfigUpdate } from './validate.ts';
import { AiConfigVersionConflict, writeAiConfig, type WriteAiConfigInput } from './write.ts';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' }));
const ddb = mockClient(client);
const NOW = new Date('2026-12-28T10:00:00.123Z');
const sleep = vi.fn(() => Promise.resolve());
const deps = () => ({
  client,
  mainTable: 'main',
  auditTable: 'audit',
  now: () => NOW,
  newId: () => '01JE0F8Q2N3V4W5X6Y7Z8A9BCD',
  sleep,
});

const input = (current = resolveAiConfig(undefined, testEnv(), { warn: () => undefined })) => {
  const v = validateAiConfigUpdate(
    {
      activeModelId: NOVA_2,
      modelSettings: {},
      monthlyImportQuota: 30,
      spendCapUsd: 0.15,
      fileLimits: { maxFiles: 10, maxPages: 30 },
      reason: 'Switch to Nova 2 Lite',
    },
    current,
  );
  return {
    staffSub: STAFF,
    actorRoles: ['admin'],
    expectedVersion: current.version,
    document: v.document,
    before: current.document,
    changed: v.changed,
    reason: v.reason,
    correlationId: 'c-1',
  } satisfies WriteAiConfigInput;
};

const reasons = (codes: string[], item?: Record<string, unknown>) => ({
  name: 'TransactionCanceledException',
  CancellationReasons: codes.map((Code, i) => ({
    Code,
    ...(i === 0 && item ? { Item: item } : {}),
  })),
});

beforeEach(() => {
  ddb.reset();
  sleep.mockClear();
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('writeAiConfig', () => {
  it('[FR-196] v0 PUT creates: the transaction holds CURRENT, HIST and the audit entry', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const out = await writeAiConfig(input(), deps());
    expect(out.version).toBe(1);
    expect(out.history).toMatchObject({
      fromVersion: 0,
      toVersion: 1,
      by: STAFF,
      changed: ['activeModelId', 'monthlyImportQuota', 'spendCapUsd'],
    });
    const cmd = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input;
    expect(cmd.ClientRequestToken).toMatch(/^[0-9a-f]{32}$/);
    const [cur, hist, aud] = cmd.TransactItems!.map((t) => t.Put!);
    expect(cur).toMatchObject({
      TableName: 'main',
      ConditionExpression: 'attribute_not_exists(PK)',
      ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      Item: {
        PK: 'CONFIG#ai',
        SK: 'CURRENT',
        entityType: 'AiConfig',
        version: 1,
        updatedAt: '2026-12-28T10:00:00.123Z',
        updatedBy: STAFF,
        spendCapMicroUsd: 150_000,
        monthlyImportQuota: 30,
        activeModelId: NOVA_2,
      },
    });
    expect(hist).toMatchObject({
      TableName: 'main',
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        PK: 'CONFIG#ai',
        SK: 'HIST#2026-12-28T10:00:00.123Z#000001',
        entityType: 'AiConfigHistory',
        fromVersion: 0,
        toVersion: 1,
        by: STAFF,
        reason: 'Switch to Nova 2 Lite',
        auditId: '01JE0F8Q2N3V4W5X6Y7Z8A9BCD',
        before: { activeModelId: NOVA_LITE, monthlyImportQuota: 20 },
        after: { activeModelId: NOVA_2, monthlyImportQuota: 30, spendCapMicroUsd: 150_000 },
      },
    });
    expect((hist!.Item as { expiresAt: number }).expiresAt).toBe(
      Math.floor(NOW.getTime() / 1000) + 365 * 86_400,
    );
    expect(aud).toMatchObject({
      TableName: 'audit',
      ConditionExpression: 'attribute_not_exists(PK)',
      Item: {
        PK: 'AUDIT#2026-12-28#0',
        action: 'ai_config.updated',
        actorId: STAFF,
        targetType: 'config',
        targetId: 'ai',
        reason: 'Switch to Nova 2 Lite',
        actorRoles: ['admin'],
        details: {
          changed: 'activeModelId,monthlyImportQuota,spendCapUsd',
          fromVersion: '0',
          toVersion: '1',
          activeModelId: NOVA_2,
        },
      },
    });
  });

  it('[FR-196] a v>0 save uses the version condition with an aliased name', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const current = resolveAiConfig({ activeModelId: NOVA_LITE, version: 4 }, testEnv(), {
      warn: () => undefined,
    });
    await writeAiConfig(input(current), deps());
    const cur = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems![0]!.Put!;
    expect(cur.ConditionExpression).toBe('#version = :v');
    expect(cur.ExpressionAttributeNames).toEqual({ '#version': 'version' });
    expect(cur.ExpressionAttributeValues).toEqual({ ':v': 4 });
    expect((cur.Item as { version: number }).version).toBe(5);
  });

  it('[FR-196] a stale version is a conflict carrying the current item', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(reasons(['ConditionalCheckFailed', 'None', 'None'], { version: { N: '7' } }));
    const err = await writeAiConfig(input(), deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiConfigVersionConflict);
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as AiConfigVersionConflict).currentItem).toEqual({ version: 7 });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[NFR-034] TransactionConflict retries the identical request (same token), then succeeds', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(reasons(['TransactionConflict', 'None', 'None']))
      .rejectsOnce(reasons(['None', 'TransactionConflict', 'None']))
      .resolves({});
    const out = await writeAiConfig(input(), deps());
    expect(out.version).toBe(1);
    const calls = ddb.commandCalls(TransactWriteCommand);
    expect(calls).toHaveLength(3);
    expect(calls[1]!.args[0].input).toEqual(calls[0]!.args[0].input);
    expect(calls[2]!.args[0].input).toEqual(calls[0]!.args[0].input);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('[NFR-034] persistent TransactionConflict stops after 3 retries with 503', async () => {
    ddb.on(TransactWriteCommand).rejects(reasons(['TransactionConflict', 'None', 'None']));
    await expect(writeAiConfig(input(), deps())).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(4);
  });

  it('[FR-196] CR-04: a token mismatch is a 503, never a false version conflict', async () => {
    ddb.on(TransactWriteCommand).rejects({ name: 'IdempotentParameterMismatchException' });
    const err = await writeAiConfig(input(), deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect(err).not.toBeInstanceOf(AiConfigVersionConflict);
  });

  it('[FR-196] CR-04: the token derives from the items (new auditId, new token), identical across retries', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await writeAiConfig(input(), deps());
    await writeAiConfig(input(), { ...deps(), newId: () => '01JE0F8Q2N3V4W5X6Y7Z8A9BCE' });
    const [a, b] = ddb
      .commandCalls(TransactWriteCommand)
      .map((c) => c.args[0].input.ClientRequestToken);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });

  it('[FR-194] a collision on the audit item is a 503, not a version conflict', async () => {
    ddb.on(TransactWriteCommand).rejects(reasons(['None', 'None', 'ConditionalCheckFailed']));
    await expect(writeAiConfig(input(), deps())).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('[FR-194] an invalid actor writes nothing', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await expect(writeAiConfig({ ...input(), staffSub: 'not-a-sub' }, deps())).rejects.toThrow(
      'invalid audit actor',
    );
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});
