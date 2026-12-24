// Tests of POST /v1/me/sign-out-all [US-005] [FR-010] [NFR-015] [NFR-014].
import {
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { SIGN_OUT_ALL_RATE_LIMIT, postSignOutAll } from './sign-out-all.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);

const profile = { status: 'active', tokensValidAfter: '2025-01-01T00:00:00.000Z' };
const handler = withPlatform(postSignOutAll);
const call = (options: Parameters<typeof jwtEvent>[0] = {}) =>
  handler(jwtEvent({ method: 'POST', path: '/v1/me/sign-out-all', ...options }), lambdaContext());
const rejection = async (p: Promise<unknown>) => {
  const res = asStructured(await p);
  return { statusCode: res.statusCode, code: (bodyOf(res) as { code?: string } | null)?.code };
};

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  cognito.reset();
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
  ddb.on(GetCommand).resolves({ Item: profile });
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
  cognito.on(AdminUserGlobalSignOutCommand).resolves({});
});

const securityNotification = () =>
  ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems![0]!.Put!.Item!);

describe('postSignOutAll', () => {
  it('[FR-010] [FR-100] writes a security_signed_out_all in-app notification, and a failure does not fail the route', async () => {
    expect(asStructured(await call()).statusCode).toBe(204);
    expect(securityNotification()).toEqual([
      expect.objectContaining({
        type: 'security_signed_out_all',
        titleKey: 'notifications.security.signedOutAll',
        params: {},
      }),
    ]);
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    expect(asStructured(await call()).statusCode).toBe(204);
  });

  it('[US-005] [FR-010] revokes refresh tokens, bumps tokensValidAfter, audits and answers 204', async () => {
    const res = asStructured(await call());
    expect(res.statusCode).toBe(204);
    expect(cognito.commandCalls(AdminUserGlobalSignOutCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: SUB,
    });
    const bump = ddb
      .commandCalls(UpdateCommand)
      .find((c) => String(c.args[0].input.UpdateExpression).includes('tokensValidAfter'));
    expect(bump?.args[0].input.ExpressionAttributeValues?.[':t']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({
      action: 'auth.signout.all',
      actorId: SUB,
      targetId: SUB,
    });
  });

  it('[NFR-015] the next request with an older token is rejected at once (cache invalidated)', async () => {
    await call(); // primes the guard cache with the old epoch, then bumps and invalidates
    setDefaultProfileReader(() =>
      Promise.resolve({ status: 'active', tokensValidAfter: '2030-01-01T00:00:00.000Z' }),
    );
    expect(await rejection(call())).toMatchObject({ statusCode: 401 });
  });

  it('[FR-010] applies the signout-all-sub limit of 10 per hour', () => {
    expect(SIGN_OUT_ALL_RATE_LIMIT).toMatchObject({
      scope: 'signout-all-sub',
      key: 'sub',
      limit: 10,
      windowSec: 3600,
    });
  });

  it('[NFR-011] answers 429 over the limit and does nothing else', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 11 } });
    expect(await rejection(call())).toMatchObject({ statusCode: 429, code: 'RATE_LIMITED' });
    expect(cognito.commandCalls(AdminUserGlobalSignOutCommand)).toHaveLength(0);
  });

  it('[NFR-009] answers 401 for an ID token', async () => {
    expect(await rejection(call({ claims: accessClaims({ token_use: 'id' }) }))).toMatchObject({
      statusCode: 401,
    });
  });

  it('[FR-010] does not bump or audit when Cognito fails', async () => {
    cognito.on(AdminUserGlobalSignOutCommand).rejects(new Error('boom'));
    await rejection(call());
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .some((c) => String(c.args[0].input.UpdateExpression).includes('tokensValidAfter')),
    ).toBe(false);
  });
});
