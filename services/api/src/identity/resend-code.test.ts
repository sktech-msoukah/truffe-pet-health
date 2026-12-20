// Tests of resend-code.ts [US-002] [FR-004] [FR-005] [NFR-011] (CL-04, CL-06).
import {
  CognitoIdentityProviderClient,
  ResendConfirmationCodeCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailDeliveryUnavailableError } from '../platform/errors.ts';
import type { HttpRequest } from '../platform/middleware/index.ts';
import { resetEmailCapCache } from './email-cap.ts';

vi.mock('../platform/secrets.ts', () => ({
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
  emailHmac: () => Promise.resolve('ab12cd34ef56ab12'),
  subjectHash: () => Promise.resolve('cafe0123cafe0123'),
  ipPrefix: (ip: string) => ip,
}));

const { resendCodeHandler, resendCodeRouteOptions } = await import('./resend-code.ts');

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const request = (): HttpRequest<undefined, undefined, { email: string }, true> =>
  ({
    event: {},
    context: { awsRequestId: 'r' },
    correlationId: 'c',
    auth: undefined,
    path: undefined,
    query: undefined,
    body: { email: 'jane@example.org' },
  }) as never;

const run = async (): Promise<{ statusCode?: number; body?: string; ms: number }> => {
  const t0 = Date.now();
  const p = resendCodeHandler(request());
  await vi.advanceTimersByTimeAsync(2000);
  const res = await p;
  return { ...(res as { statusCode?: number; body?: string }), ms: Date.now() - t0 };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('MAIN_TABLE_NAME', 'main');
  vi.stubEnv('WEB_CLIENT_ID', 'client');
  ddb.reset();
  cognito.reset();
  resetEmailCapCache();
  ddb.on(GetCommand).resolves({});
  ddb.on(PutCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  cognito.on(ResendConfirmationCodeCommand).resolves({});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const withPending = (): void => {
  ddb
    .on(GetCommand)
    .callsFake((input: { Key: { PK: string } }) =>
      input.Key.PK.startsWith('SIGNUP#') ? { Item: { language: 'fr' } } : {},
    );
};

describe('resend-code', () => {
  it('[FR-004] [CL-06] resends only with a pending item and refreshes its TTL', async () => {
    withPending();
    const res = await run();
    expect(res.statusCode).toBe(202);
    expect(JSON.parse(res.body ?? '')).toEqual({ status: 'code_sent_if_pending' });
    expect(cognito.commandCalls(ResendConfirmationCodeCommand)[0]?.args[0].input).toMatchObject({
      ClientId: 'client',
      Username: 'jane@example.org',
    });
    const upd = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(upd?.Key).toEqual({ PK: 'SIGNUP#ab12cd34ef56ab12', SK: 'SIGNUP' });
    expect(Number(upd?.ExpressionAttributeValues?.[':ttl'])).toBeGreaterThanOrEqual(
      Math.floor((Date.now() - 2000) / 1000) + 7 * 86_400,
    );
  });

  it('[FR-004] [CL-06] an expired pending item is absent and never revived; the refresh is conditional on expiry', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { language: 'fr', expiresAt: Math.floor(Date.now() / 1000) - 5 } });
    const res = await run();
    expect(res.statusCode).toBe(202);
    expect(cognito.commandCalls(ResendConfirmationCodeCommand)).toHaveLength(0);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    withPending();
    await run();
    const upd = ddb.commandCalls(UpdateCommand)[0]?.args[0].input;
    expect(upd?.ConditionExpression).toBe('attribute_exists(PK) AND #ttl > :nowSec');
    expect(upd?.ExpressionAttributeValues?.[':nowSec']).toBeTypeOf('number');
  });

  it('[FR-005] [CL-04] no pending item: no Cognito call, same body, latency floor', async () => {
    ddb.on(GetCommand).resolves({});
    const none = await run();
    withPending();
    const some = await run();
    expect(cognito.commandCalls(ResendConfirmationCodeCommand)).toHaveLength(1);
    expect(none.ms).toBeGreaterThanOrEqual(1500);
    expect(some.ms).toBeGreaterThanOrEqual(1500);
    expect(none.body).toBe(some.body);
  });

  it('[FR-005] stays neutral when Cognito does not know the user', async () => {
    withPending();
    cognito
      .on(ResendConfirmationCodeCommand)
      .rejects(Object.assign(new Error('nf'), { name: 'UserNotFoundException' }));
    const res = await run();
    expect(res.statusCode).toBe(202);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });

  it('[FR-004] [NFR-011] email cap gives 503 EMAIL_DELIVERY_UNAVAILABLE', async () => {
    withPending();
    cognito
      .on(ResendConfirmationCodeCommand)
      .rejects(Object.assign(new Error('cap'), { name: 'LimitExceededException' }));
    const p = resendCodeHandler(request());
    const assertion = expect(p).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
  });

  it('[FR-005] with the email-cap flag set, resend answers 503 for a pending and an unknown email alike', async () => {
    ddb.on(GetCommand).resolves({ Item: { PK: 'SYSTEM#EMAIL_CAP' } });
    for (let i = 0; i < 2; i++) {
      resetEmailCapCache();
      const p = resendCodeHandler(request());
      const assertion = expect(p).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
      await vi.advanceTimersByTimeAsync(2000);
      await assertion;
    }
    expect(cognito.commandCalls(ResendConfirmationCodeCommand)).toHaveLength(0);
  });

  it('[FR-005] a cap hit mid-request writes the global flag', async () => {
    withPending();
    cognito
      .on(ResendConfirmationCodeCommand)
      .rejects(Object.assign(new Error('cap'), { name: 'LimitExceededException' }));
    const p = resendCodeHandler(request());
    const assertion = expect(p).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
    const put = ddb.commandCalls(PutCommand)[0]?.args[0].input.Item;
    expect(put).toMatchObject({
      PK: 'SYSTEM#EMAIL_CAP',
      SK: 'EMAIL_CAP',
      entityType: 'EmailCapFlag',
    });
  });

  it('[NFR-011] [FR-004] declares the resend-ip and resend-email limits on a public route', () => {
    expect(resendCodeRouteOptions.public).toBe(true);
    expect(
      resendCodeRouteOptions.rateLimit?.map((l) => [l.scope, l.key, l.limit, l.windowSec]),
    ).toEqual([
      ['resend-ip', 'ip', 20, 3600],
      ['resend-email', 'email', 5, 3600],
    ]);
  });
});
