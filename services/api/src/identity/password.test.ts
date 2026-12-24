// Tests of POST /v1/me/password [US-005] [FR-012] [FR-002] [NFR-014].
import {
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminSetUserPasswordCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  RevokeTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';

const send = vi.hoisted(() => vi.fn());
vi.mock('./mail/mailer.ts', () => ({ getMailer: () => ({ send }) }));

import { PASSWORD_RATE_LIMIT, postPassword } from './password.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const body = { currentPassword: 'Truffe2026abc', newPassword: 'Truffe2027xyzw' };
const handler = withPlatform(postPassword);
const call = (overrides: Parameters<typeof jwtEvent>[0] = {}) =>
  handler(
    jwtEvent({ method: 'POST', path: '/v1/me/password', body: JSON.stringify(body), ...overrides }),
    lambdaContext(),
  );
const rejection = async (p: Promise<unknown>) => {
  const res = asStructured(await p);
  return { statusCode: res.statusCode, code: (bodyOf(res) as { code?: string } | null)?.code };
};

const profile = {
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'en',
  timeZone: 'Europe/Paris',
};

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  send.mockReset().mockResolvedValue('sent');
  clearSessionCache();
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  process.env.SERVER_CLIENT_ID = 'serverclient';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(GetCommand).resolves({ Item: profile });
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
  cognito
    .on(AdminInitiateAuthCommand)
    .resolves({ AuthenticationResult: { AccessToken: 'a', RefreshToken: 'r' } });
  cognito.on(RevokeTokenCommand).resolves({});
  cognito.on(AdminSetUserPasswordCommand).resolves({});
  cognito
    .on(AdminGetUserCommand)
    .resolves({ UserAttributes: [{ Name: 'email', Value: 'jane@example.org' }] });
});

const securityNotification = () =>
  ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems![0]!.Put!.Item!);

describe('postPassword', () => {
  it('[US-005] [FR-012] re-authenticates, sets the password, revokes, emails, audits and answers 204', async () => {
    const res = asStructured(await call());
    expect(res.statusCode).toBe(204);
    expect(cognito.commandCalls(AdminInitiateAuthCommand)[0]!.args[0].input).toMatchObject({
      ClientId: 'serverclient',
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: 'jane@example.org', PASSWORD: body.currentPassword },
    });
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: SUB,
      Password: body.newPassword,
      Permanent: true,
    });
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input).toEqual({
      ClientId: 'serverclient',
      Token: 'r',
    });
    expect(cognito.commandCalls(ChangePasswordCommand)).toHaveLength(0);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'jane@example.org', template: 'passwordChanged', lang: 'en' }),
    );
    const audit = ddb.commandCalls(PutCommand)[0]!.args[0].input.Item!;
    expect(audit).toMatchObject({ action: 'auth.password.changed', actorId: SUB, targetId: SUB });
    expect(JSON.stringify(audit)).not.toContain('Truffe2027xyzw');
  });

  it('[FR-017] [FR-100] writes a security_password_changed in-app notification, without any content', async () => {
    expect(asStructured(await call()).statusCode).toBe(204);
    const [item, ...rest] = securityNotification();
    expect(rest).toHaveLength(0);
    expect(item).toMatchObject({
      PK: `USER#${SUB}`,
      type: 'security_password_changed',
      titleKey: 'notifications.security.passwordChanged',
      channel: 'inapp',
      read: false,
      params: {},
    });
    expect(JSON.stringify(item)).not.toContain('jane@example.org');
  });

  it('[FR-017] a failing in-app notification never fails the password change', async () => {
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    expect(asStructured(await call()).statusCode).toBe(204);
  });

  it('[US-008] [FR-017] the security email is still sent when the user turned email reminders off', async () => {
    ddb.on(GetCommand).resolves({
      Item: {
        ...profile,
        notify: { emailReminders: false, sendTime: '07:30', defaultLeadDays: [7, 0] },
      },
    });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(204);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'jane@example.org', template: 'passwordChanged', lang: 'en' }),
    );
  });

  it('[US-005] [FR-012] an MFA challenge also proves the password and is abandoned', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' });
    expect(asStructured(await call()).statusCode).toBe(204);
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(1);
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(0);
  });

  it('[NFR-009] [FR-008] a correct password with an abandoned MFA challenge undoes only its own lockout increment (m3, ASVS F-1)', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's' });
    await call();
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    const undo = ddb
      .commandCalls(UpdateCommand)
      .map((c) => c.args[0].input)
      .find((i) => i.UpdateExpression === 'SET failedAttempts = failedAttempts - :one');
    expect(undo?.Key).toEqual({ PK: `USER#${SUB}`, SK: 'LOCKOUT' });
    expect(undo?.ConditionExpression).toContain('attribute_not_exists(lockedUntil)');
  });

  it('[FR-002] InvalidParameterException on the new password also gives 400 password_rule', async () => {
    cognito
      .on(AdminSetUserPasswordCommand)
      .rejects(Object.assign(new Error('x'), { name: 'InvalidParameterException' }));
    const res = asStructured(await call());
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it.each([' Truffe2027xyzw', 'Truffe2027xyzw ', 'Truffeabcdef٣'])(
    '[FR-002] [FR-012] the schema rejects the new password %j before any Cognito call',
    async (newPassword) => {
      const res = asStructured(
        await call({
          body: JSON.stringify({ currentPassword: body.currentPassword, newPassword }),
        }),
      );
      expect(res.statusCode).toBe(400);
      expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(0);
    },
  );

  it('[FR-002] answers 400 VALIDATION_FAILED when Cognito rejects the new password (InvalidPasswordException)', async () => {
    cognito
      .on(AdminSetUserPasswordCommand)
      .rejects(Object.assign(new Error('x'), { name: 'InvalidPasswordException' }));
    const res = asStructured(await call());
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: ['newPassword'], code: 'password_rule' }] },
    });
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('[FR-012] [NFR-011] applies the password-sub limit of 5 per 15 minutes', () => {
    expect(PASSWORD_RATE_LIMIT).toMatchObject({
      scope: 'password-sub',
      key: 'sub',
      limit: 5,
      windowSec: 900,
    });
  });

  it('[NFR-011] answers 429 when the per-account limit is exceeded, without calling Cognito', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(await rejection(call())).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(0);
  });

  it('[FR-012] answers 400 INVALID_CREDENTIALS on a wrong current password and writes no audit or email', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .rejects(Object.assign(new Error('x'), { name: 'NotAuthorizedException' }));
    expect(await rejection(call())).toMatchObject({ statusCode: 400, code: 'INVALID_CREDENTIALS' });
    expect(send).not.toHaveBeenCalled();
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(0);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[NFR-011] answers 429 when the account is locked by the pre-authentication trigger', async () => {
    cognito.on(AdminInitiateAuthCommand).rejects(
      Object.assign(new Error('PreAuthentication failed with error TOO_MANY_ATTEMPTS.'), {
        name: 'UserLambdaValidationException',
      }),
    );
    expect(await rejection(call())).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(0);
  });

  it('[FR-002] answers 400 VALIDATION_FAILED for a weak new password', async () => {
    const err = await rejection(call({ body: JSON.stringify({ ...body, newPassword: 'short' }) }));
    expect(err).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(0);
  });

  it('[NFR-009] answers 401 for an ID token', async () => {
    expect(await rejection(call({ claims: accessClaims({ token_use: 'id' }) }))).toMatchObject({
      statusCode: 401,
    });
  });

  it('[NFR-015] answers 401 when the session was invalidated (iat before tokensValidAfter)', async () => {
    setDefaultProfileReader(() =>
      Promise.resolve({ status: 'active', tokensValidAfter: '2030-01-01T00:00:00.000Z' }),
    );
    expect(await rejection(call())).toMatchObject({ statusCode: 401 });
  });

  it('[FR-012] still succeeds when the security email cannot be sent', async () => {
    send.mockRejectedValue(new Error('ses down'));
    expect(asStructured(await call()).statusCode).toBe(204);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('[FR-012] answers 400 INVALID_CREDENTIALS when the account email cannot be determined', async () => {
    cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [] });
    expect(await rejection(call())).toMatchObject({ statusCode: 400, code: 'INVALID_CREDENTIALS' });
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)).toHaveLength(0);
  });

  it('[NFR-014] returns an empty body', async () => {
    expect(bodyOf(await call())).toBeNull();
  });
});
