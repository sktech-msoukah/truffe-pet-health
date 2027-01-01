// Tests of sign-up.ts [US-001] [US-002] [FR-001] [FR-002] [FR-003] [FR-005] [FR-006] [NFR-011] (CL-01, CL-03, CL-04).
import {
  AdminDeleteUserCommand,
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { SignUpRequestSchema } from '@truffe-pet-health/shared/api/auth';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmailDeliveryUnavailableError, ValidationError } from '../platform/errors.ts';
import { logger, metrics } from '../platform/logger.ts';
import type { HttpRequest } from '../platform/middleware/index.ts';
import { resetEmailCapCache } from './email-cap.ts';
import { setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { clearLegalVersionCache } from './legal-versions.ts';

const sendMail = vi.fn();
vi.mock('./mail/mailer.ts', () => ({ getMailer: () => ({ send: sendMail }) }));
vi.mock('../platform/secrets.ts', () => ({
  normaliseEmail: (e: string) => e.trim().toLowerCase(),
  emailHmac: () => Promise.resolve('ab12cd34ef56ab12'),
  subjectHash: () => Promise.resolve('cafe0123cafe0123'),
  ipPrefix: (ip: string) => ip,
}));

const { signUpHandler, signUpRouteOptions } = await import('./sign-up.ts');

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const lambda = mockClient(LambdaClient);

const body = SignUpRequestSchema.parse({
  email: ' Jane@Example.org ',
  password: 'Truffe2026abc',
  acceptTerms: true,
  acceptPrivacy: true,
  ageConfirmed: true,
  locale: 'fr',
  timeZone: 'Europe/Paris',
});

const request = (): HttpRequest<undefined, undefined, typeof body, true> =>
  ({
    event: { requestContext: { http: { sourceIp: '203.0.113.7' } } },
    context: { awsRequestId: 'req-1' },
    correlationId: 'corr-1',
    auth: undefined,
    path: undefined,
    query: undefined,
    body,
  }) as never;

const run = async (): Promise<{ statusCode?: number; body?: string; ms: number }> => {
  const t0 = Date.now();
  const p = signUpHandler(request());
  await vi.advanceTimersByTimeAsync(2000);
  const res = await p;
  return { ...(res as { statusCode?: number; body?: string }), ms: Date.now() - t0 };
};

const exists = () => Object.assign(new Error('x'), { name: 'UsernameExistsException' });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('MAIN_TABLE_NAME', 'main');
  vi.stubEnv('AUDIT_TABLE_NAME', 'audit');
  vi.stubEnv('USER_POOL_ID', 'pool');
  vi.stubEnv('WEB_CLIENT_ID', 'client');
  ddb.reset();
  cognito.reset();
  lambda.reset();
  lambda.on(InvokeCommand).resolves({ StatusCode: 202 });
  vi.stubEnv('SIGNUP_REPLAY_FUNCTION_NAME', 'replay-fn');
  resetEmailCapCache();
  ddb.on(GetCommand).resolves({});
  sendMail.mockReset().mockResolvedValue('sent');
  clearLegalVersionCache();
  setManifestForTests(
    (['terms', 'privacy'] as const).map((docType) => ({
      docType,
      seq: 2,
      versionLabel: '2026-01',
      material: true,
      effectiveAt: '2026-01-01T00:00:00Z',
    })),
  );
  ddb.on(PutCommand).resolves({});
  ddb.on(DeleteCommand).resolves({});
  cognito.on(SignUpCommand).resolves({ UserSub: 'sub' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const pendingPut = () =>
  ddb.commandCalls(PutCommand).find((c) => c.args[0].input.TableName === 'main')?.args[0].input
    .Item;
const auditActions = (): unknown[] =>
  ddb
    .commandCalls(PutCommand)
    .filter((c) => c.args[0].input.TableName === 'audit')
    .map((c): unknown => c.args[0].input.Item?.action);

describe('sign-up', () => {
  it('[US-001] [FR-001] [FR-003] [FR-006] [CL-01] records the pending consents then calls Cognito with the nonce', async () => {
    const res = await run();
    expect(res.statusCode).toBe(202);
    expect(JSON.parse(res.body ?? '')).toEqual({ status: 'verification_pending' });
    const item = pendingPut();
    expect(item).toMatchObject({
      PK: 'SIGNUP#ab12cd34ef56ab12',
      SK: 'SIGNUP',
      entityType: 'PendingSignUp',
      language: 'fr',
      timeZone: 'Europe/Paris',
      consents: {
        terms: { seq: 2, versionLabel: '2026-01', lang: 'fr' },
        privacy: { seq: 2, versionLabel: '2026-01', lang: 'fr' },
        age15: { seq: 1 },
      },
    });
    expect(item).not.toHaveProperty('email');
    expect(JSON.stringify(item)).not.toContain('Truffe2026abc');
    const input = cognito.commandCalls(SignUpCommand)[0]?.args[0].input;
    expect(input).toMatchObject({
      ClientId: 'client',
      Username: 'jane@example.org',
      ClientMetadata: { nonce: (item as { nonce: string }).nonce },
      UserAttributes: [
        { Name: 'email', Value: 'jane@example.org' },
        { Name: 'locale', Value: 'fr' },
      ],
    });
    expect(auditActions()).toEqual(['auth.signup.requested']);
  });

  it('[NFR-011] [FR-001] declares the signup-ip and signup-email limits on a public route', () => {
    expect(signUpRouteOptions.public).toBe(true);
    expect(
      signUpRouteOptions.rateLimit?.map((l) => [l.scope, l.key, l.limit, l.windowSec]),
    ).toEqual([
      ['signup-ip', 'ip', 10, 3600],
      ['signup-email', 'email', 3, 3600],
    ]);
  });

  it('[FR-005] [FR-003] existing CONFIRMED account: informational email in the holder language, pending deleted, same body', async () => {
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({
      UserStatus: 'CONFIRMED',
      UserAttributes: [{ Name: 'locale', Value: 'en' }],
    });
    const fresh = await run();
    const body1 = fresh.body;
    expect(sendMail).toHaveBeenCalledWith({
      to: 'jane@example.org',
      template: 'signUpAttempt',
      lang: 'en',
    });
    expect(ddb.commandCalls(DeleteCommand)[0]?.args[0].input.Key).toEqual({
      PK: 'SIGNUP#ab12cd34ef56ab12',
      SK: 'SIGNUP',
    });
    expect(auditActions()).toEqual(['auth.signup.existing']);
    expect(fresh.statusCode).toBe(202);
    expect(JSON.parse(body1 ?? '')).toEqual({ status: 'verification_pending' });
  });

  it('[FR-005] [CL-04] emits SignUpAttemptEmailDeferred only when the 600 ms cap wins over a slow email send', async () => {
    const add = vi.spyOn(metrics, 'addMetric').mockImplementation(() => metrics);
    vi.spyOn(metrics, 'publishStoredMetrics').mockImplementation(() => metrics);
    cognito.on(SignUpCommand).rejects(exists());
    cognito
      .on(AdminGetUserCommand)
      .resolves({ UserStatus: 'CONFIRMED', UserAttributes: [{ Name: 'locale', Value: 'en' }] });
    await run();
    expect(add).not.toHaveBeenCalledWith('SignUpAttemptEmailDeferred', expect.anything(), 1);
    sendMail.mockReturnValue(new Promise(() => undefined));
    expect((await run()).statusCode).toBe(202);
    expect(add).toHaveBeenCalledWith('SignUpAttemptEmailDeferred', 'Count', 1);
  });

  it('[FR-005] [CL-04] emits SignUpWorkMs with the path dimension, never the email', async () => {
    const add = vi.spyOn(metrics, 'addMetric').mockImplementation(() => metrics);
    const dim = vi.spyOn(metrics, 'addDimension').mockImplementation(() => metrics);
    vi.spyOn(metrics, 'publishStoredMetrics').mockImplementation(() => metrics);
    await run();
    expect(dim).toHaveBeenLastCalledWith('path', 'new');
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'CONFIRMED' });
    await run();
    expect(dim).toHaveBeenLastCalledWith('path', 'existing_confirmed');
    cognito.reset();
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'UNCONFIRMED' });
    await run();
    expect(dim).toHaveBeenLastCalledWith('path', 'existing_unconfirmed');
    expect(add).toHaveBeenCalledWith('SignUpWorkMs', 'Milliseconds', expect.any(Number));
    for (const c of dim.mock.calls) expect(String(c[1])).not.toContain('@');
  });

  it('[FR-005] [CL-03] [NFR-011] existing UNCONFIRMED account: async Invoke (Event) with the replay payload, no delete, no second SignUp', async () => {
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'UNCONFIRMED' });
    const res = await run();
    expect(res.statusCode).toBe(202);
    const calls = lambda.commandCalls(InvokeCommand);
    expect(calls).toHaveLength(1);
    const input = calls[0]?.args[0].input;
    expect(input?.FunctionName).toBe('replay-fn');
    expect(input?.InvocationType).toBe('Event');
    expect(JSON.parse(Buffer.from(input?.Payload as Uint8Array).toString('utf8'))).toEqual({
      email: 'jane@example.org',
      password: 'Truffe2026abc',
      locale: 'fr',
      timeZone: 'Europe/Paris',
      nonce: (pendingPut() as { nonce: string }).nonce,
    });
    expect(cognito.commandCalls(AdminDeleteUserCommand)).toHaveLength(0);
    expect(cognito.commandCalls(SignUpCommand)).toHaveLength(1);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    expect(sendMail).not.toHaveBeenCalled();
    expect(auditActions()).toEqual(['auth.signup.requested']);
  });

  it('[FR-005] [CL-03] [CL-04] Invoke failure is logged as SIGNUP_REPLAY_ENQUEUE_FAILED and still answers the neutral 202 at the floor', async () => {
    const error = vi.spyOn(logger, 'error');
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'UNCONFIRMED' });
    lambda
      .on(InvokeCommand)
      .rejects(Object.assign(new Error('x'), { name: 'ThrottlingException' }));
    const res = await run();
    expect(res.statusCode).toBe(202);
    expect(res.ms).toBeGreaterThanOrEqual(1500);
    expect(error).toHaveBeenCalledWith('SIGNUP_REPLAY_ENQUEUE_FAILED', {
      errorName: 'ThrottlingException',
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain('Truffe2026abc');
  });

  it('[FR-005] [CL-04] answers no earlier than 1,000 ms with an identical body on new, existing and unconfirmed paths', async () => {
    const results: { body?: string; ms: number }[] = [];
    results.push(await run());
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'CONFIRMED' });
    results.push(await run());
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'UNCONFIRMED' });
    results.push(await run());
    for (const r of results) expect(r.ms).toBeGreaterThanOrEqual(1500);
    expect(new Set(results.map((r) => r.body)).size).toBe(1);
  });

  it('[FR-004] [NFR-011] Cognito email cap (LimitExceededException) gives 503 EMAIL_DELIVERY_UNAVAILABLE and drops the pending item', async () => {
    cognito
      .on(SignUpCommand)
      .rejects(Object.assign(new Error('cap'), { name: 'LimitExceededException' }));
    const p = signUpHandler(request());
    const assertion = expect(p).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[FR-005] a mid-request cap hit writes the global email-cap flag', async () => {
    cognito
      .on(SignUpCommand)
      .rejects(Object.assign(new Error('cap'), { name: 'LimitExceededException' }));
    const p = signUpHandler(request());
    const assertion = expect(p).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
    const flag = ddb
      .commandCalls(PutCommand)
      .map((c) => c.args[0].input.Item)
      .find((i) => i?.PK === 'SYSTEM#EMAIL_CAP');
    expect(flag).toMatchObject({ SK: 'EMAIL_CAP', entityType: 'EmailCapFlag' });
    expect(Number(flag?.expiresAt)).toBeGreaterThan(Date.now() / 1000);
  });

  it('[FR-005] with the flag set, a new and an existing email get the same 503 before any Cognito call, after the floor', async () => {
    ddb.on(GetCommand).resolves({ Item: { PK: 'SYSTEM#EMAIL_CAP' } });
    for (const existing of [false, true]) {
      resetEmailCapCache();
      if (existing) cognito.on(SignUpCommand).rejects(exists());
      const t0 = Date.now();
      const p = signUpHandler(request());
      const assertion = expect(p).rejects.toBeInstanceOf(EmailDeliveryUnavailableError);
      await vi.advanceTimersByTimeAsync(2000);
      await assertion;
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1500);
    }
    expect(cognito.commandCalls(SignUpCommand)).toHaveLength(0);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[FR-003] rolls the pending item back and rethrows on an unexpected Cognito failure', async () => {
    cognito.on(SignUpCommand).rejects(new Error('boom'));
    const p = signUpHandler(request());
    const assertion = expect(p).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[FR-002] [FR-003] schema rejects a weak password and missing consents', () => {
    expect(SignUpRequestSchema.safeParse({ ...body, password: 'short' }).success).toBe(false);
    expect(SignUpRequestSchema.safeParse({ ...body, acceptTerms: false }).success).toBe(false);
  });

  it.each(['InvalidPasswordException', 'InvalidParameterException'])(
    '[FR-002] [FR-005] %s from Cognito: 400 password_rule at the floor for a new email; an existing UNCONFIRMED one answers the neutral 202 at the floor (replay is async)',
    async (name) => {
      const rejected = Object.assign(new Error('x'), { name });
      const outcomes: { status: number; ms: number; details: unknown }[] = [];
      for (const existing of [false, true]) {
        cognito.on(SignUpCommand).rejects(existing ? exists() : rejected);
        cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'UNCONFIRMED', UserAttributes: [] });
        const t0 = Date.now();
        const p = signUpHandler(request());
        const assertion = p.then(
          () => ({ status: 202, details: undefined }),
          (e: unknown) => ({
            status: e instanceof ValidationError ? e.statusCode : 500,
            details: e instanceof ValidationError ? e.details : undefined,
          }),
        );
        await vi.advanceTimersByTimeAsync(2000);
        const out = await assertion;
        outcomes.push({ ...out, ms: Date.now() - t0 });
      }
      expect(outcomes[0]?.status).toBe(400);
      expect(outcomes[1]?.status).toBe(202);
      expect(outcomes[0]?.details).toEqual({
        issues: [{ path: ['password'], code: 'password_rule' }],
      });
      for (const o of outcomes) expect(o.ms).toBeGreaterThanOrEqual(1500);
    },
  );

  it('[FR-003] the rollback only deletes this request own pending item (nonce condition, m1)', async () => {
    cognito.on(SignUpCommand).rejects(new Error('boom'));
    const p = signUpHandler(request());
    const assertion = expect(p).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
    const input = ddb.commandCalls(DeleteCommand)[0]?.args[0].input;
    expect(input?.ConditionExpression).toBe('nonce = :mine');
    expect(input?.ExpressionAttributeValues).toEqual({
      ':mine': (pendingPut() as { nonce: string }).nonce,
    });
  });

  it('[FR-003] a lost nonce race on rollback is ignored (the other sign-up keeps its item)', async () => {
    cognito.on(SignUpCommand).rejects(new Error('boom'));
    ddb
      .on(DeleteCommand)
      .rejects(Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' }));
    const p = signUpHandler(request());
    const assertion = expect(p).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(2000);
    await assertion;
  });

  it('[FR-005] a slow informational email cannot push the confirmed-existing path past the floor (m2)', async () => {
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'CONFIRMED', UserAttributes: [] });
    sendMail.mockImplementation(() => new Promise(() => undefined));
    const t0 = Date.now();
    const p = signUpHandler(request());
    await vi.advanceTimersByTimeAsync(1600);
    const res = (await p) as { statusCode?: number };
    expect(res.statusCode).toBe(202);
    expect(Date.now() - t0).toBeLessThan(1700);
  });

  it('[FR-206] [CL-12] a new sign-up adds one signups#_ counter in the UTC month', async () => {
    const res = await run();
    expect(res.statusCode).toBe(202);
    const counters = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .filter((i) => JSON.stringify(i.Key).includes('METRICS#'));
    expect(counters).toHaveLength(1);
    expect(counters[0]?.Key?.PK).toMatch(/^METRICS#\d{4}-\d{2}$/);
    expect(counters[0]?.Key?.SK).toBe('signups#_');
  });

  it('[FR-206] [CL-12] an existing account adds no signups counter (no Cognito SignUp success)', async () => {
    cognito.on(SignUpCommand).rejects(exists());
    cognito.on(AdminGetUserCommand).resolves({ UserStatus: 'CONFIRMED', UserAttributes: [] });
    expect((await run()).statusCode).toBe(202);
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .filter((c) => JSON.stringify(c.args[0].input.Key).includes('METRICS#')),
    ).toHaveLength(0);
  });

  it('[FR-206] [NFR-011] [CL-12] a failing signups counter never changes the 202 answer', async () => {
    ddb.on(UpdateCommand).rejects(new Error('ProvisionedThroughputExceeded'));
    const res = await run();
    expect(res.statusCode).toBe(202);
    expect(JSON.parse(res.body ?? '')).toEqual({ status: 'verification_pending' });
  });
});
