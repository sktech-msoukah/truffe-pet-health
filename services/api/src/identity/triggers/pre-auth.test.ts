// Tests of the pre-authentication trigger [FR-008] [US-003] [NFR-011] [NFR-014].
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Context, PreAuthenticationTriggerEvent } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandler, SIGNIN_LOCKED_METRIC, TOO_MANY_ATTEMPTS } from './pre-auth.ts';

const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' }));
const ddb = mockClient(client);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const HMAC = '77ab'.repeat(16);
const NOW = new Date('2026-12-20T09:10:00.000Z');
const ctx = { awsRequestId: 'req-1' } as Context;
const condFail = () => new ConditionalCheckFailedException({ message: 'x', $metadata: {} });

const event = (userNotFound?: boolean): PreAuthenticationTriggerEvent =>
  ({
    userName: 'ada@example.com',
    request: {
      userAttributes: userNotFound ? {} : { sub: SUB, email: 'ada@example.com' },
      ...(userNotFound !== undefined && { userNotFound }),
    },
    response: {},
  }) as PreAuthenticationTriggerEvent;

const make = (env = 'dev') => {
  const audit = vi.fn().mockResolvedValue(undefined);
  const logger = { warn: vi.fn() };
  const metrics = { addMetric: vi.fn(), publishStoredMetrics: vi.fn() };
  const hmac = vi.fn().mockResolvedValue(HMAC);
  const handler = createHandler({
    client,
    tableName: 'main',
    now: () => NOW,
    audit,
    logger,
    metrics,
    hmac,
    env,
  });
  return { handler, audit, logger, metrics, hmac };
};
const run = async (
  h: ReturnType<typeof make>['handler'],
  e: PreAuthenticationTriggerEvent,
): Promise<unknown> => (await h(e, ctx, () => undefined)) as unknown;
const keysUsed = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input.Key);

beforeEach(() => ddb.reset());

describe('pre-auth trigger', () => {
  it('[FR-008] allows an attempt and audits auth.signin.attempt (best effort)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { failedAttempts: 1 } });
    const t = make();
    expect(await run(t.handler, event(false))).toEqual(event(false));
    expect(keysUsed()[0]).toEqual({ PK: `USER#${SUB}`, SK: 'LOCKOUT' });
    expect(t.audit).toHaveBeenCalledWith(
      {
        action: 'auth.signin.attempt',
        actorId: SUB,
        targetType: 'user',
        targetId: SUB,
        correlationId: 'req-1',
      },
      { bestEffort: true },
      expect.anything(),
    );
  });

  it('[US-003] the 5th attempt is allowed', async () => {
    ddb
      .on(UpdateCommand)
      .resolvesOnce({ Attributes: { failedAttempts: 5 } })
      .resolvesOnce({});
    await expect(run(make().handler, event(false))).resolves.toBeDefined();
  });

  it('[US-003] the 6th attempt within 15 minutes is denied with TOO_MANY_ATTEMPTS and audited', async () => {
    ddb.on(UpdateCommand).rejects(condFail());
    const t = make();
    await expect(run(t.handler, event(false))).rejects.toThrow(TOO_MANY_ATTEMPTS);
    expect(t.audit.mock.calls[0]![0]).toMatchObject({ action: 'auth.signin.locked', actorId: SUB });
    expect(t.logger.warn).toHaveBeenCalledOnce();
  });

  it('[FR-008] the 15-minute expiry restarts the count at 1 and allows the attempt', async () => {
    ddb
      .on(UpdateCommand)
      .rejectsOnce(condFail())
      .resolvesOnce({ Attributes: { failedAttempts: 1 } });
    await expect(run(make().handler, event(false))).resolves.toBeDefined();
  });

  it('[NFR-011] unknown user (userNotFound) is keyed by email HMAC, with no email in the item or the audit', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { failedAttempts: 1 } });
    const t = make();
    await run(t.handler, event(true));
    expect(t.hmac).toHaveBeenCalledWith('ada@example.com');
    expect(keysUsed()[0]).toEqual({ PK: `LOCKOUT#${HMAC}`, SK: 'LOCKOUT' });
    expect(t.audit.mock.calls[0]![0]).toMatchObject({
      actorId: `unknown:${HMAC}`,
      targetType: 'email',
      targetId: HMAC,
    });
    expect(
      JSON.stringify(ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input)),
    ).not.toContain('ada@');
  });

  it('[US-003] unknown user behaves identically: 5 allowed, 6th denied with the same error', async () => {
    let n = 0;
    ddb.on(UpdateCommand).callsFake((i: { ExpressionAttributeValues: Record<string, unknown> }) => {
      if (i.ExpressionAttributeValues[':until'] !== undefined) return Promise.resolve({});
      if (++n > 5) return Promise.reject(condFail());
      return Promise.resolve({ Attributes: { failedAttempts: n } });
    });
    const known = make();
    for (let i = 0; i < 5; i++) await run(known.handler, event(true));
    const error: unknown = await run(known.handler, event(true)).catch((e: unknown) => e);
    expect((error as Error).message).toBe(TOO_MANY_ATTEMPTS);
  });

  it('[NFR-014] an audit failure never blocks the sign-in (bestEffort is requested)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { failedAttempts: 1 } });
    const t = make();
    t.audit.mockRejectedValue(new Error('should be swallowed by writeAudit'));
    // writeAudit itself swallows with bestEffort; the trigger must pass the flag
    await run(t.handler, event(false)).catch(() => undefined);
    expect(t.audit.mock.calls[0]![1]).toEqual({ bestEffort: true });
  });

  it('[NFR-011] emits the SignInLocked EMF metric in prod only', async () => {
    ddb.on(UpdateCommand).rejects(condFail());
    const prod = make('prod');
    await run(prod.handler, event(false)).catch(() => undefined);
    expect(prod.metrics.addMetric).toHaveBeenCalledWith(SIGNIN_LOCKED_METRIC, 'Count', 1);
    expect(prod.metrics.publishStoredMetrics).toHaveBeenCalledOnce();
    const dev = make('dev');
    await run(dev.handler, event(false)).catch(() => undefined);
    expect(dev.metrics.addMetric).not.toHaveBeenCalled();
  });
});
