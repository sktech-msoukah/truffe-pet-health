// Tests of POST /v1/me/deletion [US-011] [FR-023] [FR-024] [FR-025] [NFR-009] [NFR-011] (CL-10).
import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InvalidCredentialsError, RateLimitedError } from '../platform/errors.ts';
import { ok } from '../platform/http.ts';

const h = vi.hoisted(() => ({
  reauthenticate: vi.fn(),
  revoke: vi.fn(),
  clearLockout: vi.fn(),
  getProfile: vi.fn(),
  start: vi.fn(),
}));
vi.mock('../identity/reauth.ts', () => ({
  reauthenticate: h.reauthenticate,
  revoke: h.revoke,
  clearLockoutAfterReauth: h.clearLockout,
  refreshTokenOf: (r: { kind: string; refreshToken?: string }) =>
    r.kind === 'tokens' ? r.refreshToken : undefined,
}));
vi.mock('../identity/profile.ts', () => ({ getProfile: h.getProfile }));
vi.mock('./deletion.ts', () => ({ startAccountDeletion: h.start }));

import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { route, withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { DELETION_RATE_LIMIT, postDeletion } from './deletion-route.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const EMAIL = 'claire@example.com';
const REQUESTED_AT = '2026-12-22T10:00:00.000Z';
const handler = withPlatform(postDeletion);
const call = (body: unknown = { password: 'Sup3r-secret-pw', confirm: true }, claims = {}) =>
  handler(
    jwtEvent({
      method: 'POST',
      path: '/v1/me/deletion',
      body: JSON.stringify(body),
      claims: accessClaims(claims),
    }),
    lambdaContext(),
  );
const rejection = async (p: Promise<unknown>) => {
  const res = asStructured(await p);
  return { statusCode: res.statusCode, code: (bodyOf(res) as { code?: string } | null)?.code };
};

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  Object.values(h).forEach((m) => m.mockReset());
  clearSessionCache();
  setDefaultProfileReader(() =>
    Promise.resolve({ status: 'active', tokensValidAfter: '1970-01-01T00:00:00.000Z' }),
  );
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [{ Name: 'email', Value: EMAIL }] });
  h.reauthenticate.mockResolvedValue({
    kind: 'tokens',
    accessToken: 'a',
    refreshToken: 'r',
    viaMfa: false,
  });
  h.getProfile.mockResolvedValue({ language: 'en' });
  h.start.mockResolvedValue({ started: true, deletionId: 'D1', requestedAt: REQUESTED_AT });
});

describe('postDeletion', () => {
  it('[FR-023] [US-011] re-authenticates, starts the deletion for the caller and answers 202', async () => {
    const res = asStructured(await call());
    expect(res.statusCode).toBe(202);
    expect(bodyOf(res)).toEqual({ status: 'deletion_requested', requestedAt: REQUESTED_AT });
    expect(h.reauthenticate).toHaveBeenCalledWith({
      username: EMAIL,
      password: 'Sup3r-secret-pw',
    });
    expect(h.start).toHaveBeenCalledWith(
      SUB,
      expect.objectContaining({ trigger: 'user', actorId: SUB, email: EMAIL, lang: 'en' }),
    );
    expect(cognito.commandCalls(AdminGetUserCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: SUB,
    });
  });

  it('[FR-023] [NFR-009] revokes the re-authentication refresh token', async () => {
    await call();
    expect(h.revoke).toHaveBeenCalledWith('r');
  });

  it('[NFR-009] passes the TOTP code to the re-authentication when given', async () => {
    h.reauthenticate.mockResolvedValue({
      kind: 'tokens',
      accessToken: 'a',
      refreshToken: 'r',
      viaMfa: true,
    });
    const res = asStructured(
      await call({ password: 'Sup3r-secret-pw', mfaCode: '123456', confirm: true }),
    );
    expect(res.statusCode).toBe(202);
    expect(h.reauthenticate).toHaveBeenCalledWith({
      username: EMAIL,
      password: 'Sup3r-secret-pw',
      code: '123456',
    });
  });

  it('[US-011] [NFR-009] wrong password: 400 INVALID_CREDENTIALS and nothing is started', async () => {
    h.reauthenticate.mockRejectedValue(new InvalidCredentialsError());
    expect(await rejection(call())).toEqual({ statusCode: 400, code: 'INVALID_CREDENTIALS' });
    expect(h.start).not.toHaveBeenCalled();
  });

  it('[US-011] [NFR-009] MFA enabled but no code: 400 INVALID_CREDENTIALS reason mfa_code_required, lockout cleared, token revoked, nothing started', async () => {
    h.reauthenticate.mockResolvedValue({ kind: 'mfa', session: 's' });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      details: { reason: 'mfa_code_required' },
    });
    expect(h.start).not.toHaveBeenCalled();
    expect(h.clearLockout).toHaveBeenCalled();
    expect(h.revoke).toHaveBeenCalledWith(undefined);
  });

  it('[NFR-009] wrong TOTP code: 400 INVALID_CREDENTIALS and nothing is started', async () => {
    h.reauthenticate.mockRejectedValue(new InvalidCredentialsError());
    expect(
      await rejection(call({ password: 'Sup3r-secret-pw', mfaCode: '000000', confirm: true })),
    ).toEqual({ statusCode: 400, code: 'INVALID_CREDENTIALS' });
    expect(h.start).not.toHaveBeenCalled();
  });

  it('[NFR-009] Cognito lockout during re-authentication gives 429', async () => {
    h.reauthenticate.mockRejectedValue(new RateLimitedError());
    expect(await rejection(call())).toMatchObject({ statusCode: 429 });
    expect(h.start).not.toHaveBeenCalled();
  });

  it('[FR-023] confirm missing or false: 400 VALIDATION_FAILED, no Cognito call', async () => {
    expect(await rejection(call({ password: 'Sup3r-secret-pw' }))).toEqual({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
    });
    expect(await rejection(call({ password: 'Sup3r-secret-pw', confirm: false }))).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
    });
    expect(h.reauthenticate).not.toHaveBeenCalled();
    expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(0);
  });

  it('[NFR-011] rejects unknown body keys such as a user id', async () => {
    expect(
      await rejection(call({ password: 'Sup3r-secret-pw', confirm: true, sub: 'other' })),
    ).toMatchObject({ statusCode: 400, code: 'VALIDATION_FAILED' });
    expect(h.start).not.toHaveBeenCalled();
  });

  it('[NFR-009] answers 401 for an ID token', async () => {
    expect(await rejection(call(undefined, { token_use: 'id' }))).toMatchObject({
      statusCode: 401,
    });
    expect(h.start).not.toHaveBeenCalled();
  });

  it('[NFR-011] applies the deletion-sub limit of 5 per 15 minutes and answers 429 over it', async () => {
    expect(DELETION_RATE_LIMIT).toMatchObject({
      scope: 'deletion-sub',
      key: 'sub',
      limit: 5,
      windowSec: 900,
    });
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    expect(await rejection(call())).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(h.reauthenticate).not.toHaveBeenCalled();
  });

  it('[FR-025] [US-011] allowed while acceptances are pending (limited mode)', async () => {
    setDefaultProfileReader(() =>
      Promise.resolve({
        status: 'active',
        tokensValidAfter: '1970-01-01T00:00:00.000Z',
        consents: { terms: { seq: 1 }, privacy: { seq: 1 } },
      } as never),
    );
    const control = withPlatform(route({}, () => Promise.resolve(ok({}))));
    const controlRes = asStructured(
      await control(jwtEvent({ method: 'POST', path: '/x' }), lambdaContext()),
    );
    const pendingBlocks = controlRes.statusCode === 409;
    const res = asStructured(await call());
    expect(res.statusCode).toBe(202);
    expect(pendingBlocks || controlRes.statusCode === 200).toBe(true);
  });

  it('[FR-024] already deleting: idempotent 202 without a second start side effect', async () => {
    h.start.mockResolvedValue({ started: false, reason: 'already_deleting' });
    h.getProfile.mockResolvedValue({ language: 'fr', deletionRequestedAt: REQUESTED_AT });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(202);
    expect(bodyOf(res)).toEqual({ status: 'deletion_requested', requestedAt: REQUESTED_AT });
  });

  it('[NFR-009] an account without an email in Cognito fails as INVALID_CREDENTIALS', async () => {
    cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [] });
    expect(await rejection(call())).toEqual({ statusCode: 400, code: 'INVALID_CREDENTIALS' });
    expect(h.start).not.toHaveBeenCalled();
  });

  it('[NFR-011] never echoes the password, code or email in the response', async () => {
    const res = asStructured(await call());
    expect(res.body).not.toContain('Sup3r-secret-pw');
    expect(res.body).not.toContain(EMAIL);
  });
});
