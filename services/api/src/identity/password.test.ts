// Tests of POST /v1/me/password [US-005] [FR-012] [FR-002] [NFR-014].
import {
  AdminGetUserCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { withPlatform } from '../platform/middleware/index.ts';
import { clearSessionCache, setDefaultProfileReader } from '../platform/middleware/session-guard.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  BEARER,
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

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  send.mockReset().mockResolvedValue('sent');
  clearSessionCache();
  setDefaultProfileReader(() => Promise.resolve({ status: 'active', tokensValidAfter: '1970-01-01T00:00:00.000Z' }));
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(GetCommand).resolves({ Item: profile });
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
  cognito.on(ChangePasswordCommand).resolves({});
  cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [{ Name: 'email', Value: 'jane@example.org' }] });
});

describe('postPassword', () => {
  it('[US-005] [FR-012] changes the password with the raw access token, emails, audits and answers 204', async () => {
    const res = asStructured(await call());
    expect(res.statusCode).toBe(204);
    expect(cognito.commandCalls(ChangePasswordCommand)[0]!.args[0].input).toEqual({
      AccessToken: BEARER.replace('Bearer ', ''),
      PreviousPassword: body.currentPassword,
      ProposedPassword: body.newPassword,
    });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'jane@example.org', template: 'passwordChanged', lang: 'en' }),
    );
    const audit = ddb.commandCalls(PutCommand)[0]!.args[0].input.Item!;
    expect(audit).toMatchObject({ action: 'auth.password.changed', actorId: SUB, targetId: SUB });
    expect(JSON.stringify(audit)).not.toContain('Truffe2027xyzw');
  });

  it('[FR-012] [NFR-011] applies the password-sub limit of 5 per 15 minutes', () => {
    expect(PASSWORD_RATE_LIMIT).toMatchObject({ scope: 'password-sub', key: 'sub', limit: 5, windowSec: 900 });
  });

  it('[NFR-011] answers 429 when the per-account limit is exceeded, without calling Cognito', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(await rejection(call())).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(cognito.commandCalls(ChangePasswordCommand)).toHaveLength(0);
  });

  it('[FR-012] answers 400 INVALID_CREDENTIALS on a wrong current password and writes no audit or email', async () => {
    cognito.on(ChangePasswordCommand).rejects(Object.assign(new Error('x'), { name: 'NotAuthorizedException' }));
    expect(await rejection(call())).toMatchObject({ statusCode: 400, code: 'INVALID_CREDENTIALS' });
    expect(send).not.toHaveBeenCalled();
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
  });

  it('[FR-002] answers 400 VALIDATION_FAILED for a weak new password', async () => {
    const err = await rejection(call({ body: JSON.stringify({ ...body, newPassword: 'short' }) }));
    expect(err).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(cognito.commandCalls(ChangePasswordCommand)).toHaveLength(0);
  });

  it('[NFR-009] answers 401 for an ID token', async () => {
    expect(await rejection(call({ claims: accessClaims({ token_use: 'id' }) }))).toMatchObject({
      statusCode: 401,
    });
  });

  it('[NFR-015] answers 401 when the session was invalidated (iat before tokensValidAfter)', async () => {
    setDefaultProfileReader(() => Promise.resolve({ status: 'active', tokensValidAfter: '2030-01-01T00:00:00.000Z' }));
    expect(await rejection(call())).toMatchObject({ statusCode: 401 });
  });

  it('[FR-012] answers 401 when the Authorization header carries no bearer token', async () => {
    expect(await rejection(call({ headers: { authorization: 'Basic abc' } }))).toMatchObject({ statusCode: 401 });
  });

  it('[FR-012] still succeeds when the security email cannot be sent', async () => {
    send.mockRejectedValue(new Error('ses down'));
    expect(asStructured(await call()).statusCode).toBe(204);
    expect(ddb.commandCalls(PutCommand)).toHaveLength(1);
  });

  it('[FR-012] still succeeds when the email address cannot be read', async () => {
    cognito.on(AdminGetUserCommand).rejects(new Error('nope'));
    expect(asStructured(await call()).statusCode).toBe(204);
    expect(send).not.toHaveBeenCalled();
  });

  it('[NFR-014] returns an empty body', async () => {
    expect(bodyOf(await call())).toBeNull();
  });
});
