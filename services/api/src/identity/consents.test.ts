// Tests of POST /v1/me/consents [US-002] [FR-003] [FR-006] [NFR-014] [NFR-015] (CL-19).
import {
  AdminGetUserCommand,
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
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import * as secrets from '../platform/secrets.ts';
import { consentsRouteOptions, postConsents } from './consents.ts';
import { setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { clearLegalVersionCache } from './legal-versions.ts';

vi.mock('../platform/secrets.ts', async (orig) => ({
  ...(await orig<typeof secrets>()),
  emailHmac: () => Promise.resolve('a'.repeat(64)),
}));

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const handler = withPlatform(postConsents);
const BODY = { acceptTerms: true, acceptPrivacy: true, ageConfirmed: true, locale: 'fr' };
const call = (body: unknown = BODY, options: Parameters<typeof jwtEvent>[0] = {}) =>
  handler(
    jwtEvent({ method: 'POST', path: '/v1/me/consents', body: JSON.stringify(body), ...options }),
    lambdaContext(),
  );
const PROFILE = {
  status: 'active',
  language: 'fr',
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
  createdAt: '2026-12-20T10:00:00.000Z',
};

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  clearSessionCache();
  clearLegalVersionCache();
  secrets.resetSecretsCache();
  setDefaultProfileReader(() => Promise.resolve(undefined));
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(PutCommand).resolves({});
  setManifestForTests(
    (['terms', 'privacy'] as const).map((docType) => ({
      docType,
      seq: 3,
      versionLabel: '2026-12',
      material: true,
      effectiveAt: '2026-01-01T00:00:00Z',
    })),
  );
  ddb.on(TransactWriteCommand).resolves({});
  cognito.on(AdminGetUserCommand).resolves({
    UserAttributes: [
      { Name: 'email', Value: 'Jane@Example.org' },
      { Name: 'email_verified', Value: 'true' },
    ],
    UserMFASettingList: ['SOFTWARE_TOKEN_MFA'],
  });
});

describe('postConsents', () => {
  it('[US-002] [FR-003] creates PROFILE + 3 first-sign-in consents without SIGNUP delete, audits, answers 201', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({})
      .resolves({ Item: { ...PROFILE, mfaEnabled: true } });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(201);
    expect(bodyOf(res)).toMatchObject({ sub: SUB, language: 'fr', mfaEnabled: true });
    expect(cognito.commandCalls(AdminGetUserCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      Username: 'jane.doe@example.org',
    });
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems ?? [];
    expect(items).toHaveLength(5);
    expect(items.some((i) => i.Update?.Key?.SK === 'ACTIVITY')).toBe(true);
    expect(items.some((i) => i.Delete !== undefined)).toBe(false);
    expect(items[0]?.Put?.Item).toMatchObject({
      mfaEnabled: true,
      emailVerified: true,
      GSI2PK: `EMAIL#${'a'.repeat(64)}`,
    });
    // m4: the caller's current token must stay valid after recovery.
    expect(items[0]?.Put?.Item).toMatchObject({ tokensValidAfter: '1970-01-01T00:00:00.000Z' });
    expect(items[1]?.Put?.Item).toMatchObject({
      docType: 'terms',
      seq: 3,
      versionLabel: '2026-12',
      source: 'first-sign-in',
    });
    const audit = ddb.commandCalls(PutCommand).map((c) => c.args[0].input.Item);
    expect(audit.some((i) => JSON.stringify(i).includes('auth.consents.recorded'))).toBe(true);
  });

  it('[US-002] [FR-215] recovery succeeds when ACTIVITY already exists (F-01 regression): no condition on the ACTIVITY item', async () => {
    ddb
      .on(GetCommand)
      .resolvesOnce({})
      .resolves({ Item: { ...PROFILE } });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(201);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems ?? [];
    const activity = items.find((i) => i.Update?.Key?.SK === 'ACTIVITY')?.Update;
    expect(activity?.ConditionExpression).toBeUndefined();
    expect(activity?.UpdateExpression).toContain('if_not_exists(lastSignInAt');
  });

  it('[FR-003] an existing profile answers 200 without any write', async () => {
    ddb.on(GetCommand).resolves({ Item: PROFILE });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(200);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(0);
  });

  it('[FR-003] a concurrent creation (ConditionalCheckFailed) re-reads and answers 200', async () => {
    ddb.on(GetCommand).resolvesOnce({}).resolves({ Item: PROFILE });
    const { TransactionCanceledException } = await import('@aws-sdk/client-dynamodb');
    ddb.on(TransactWriteCommand).rejects(
      new TransactionCanceledException({
        message: 'x',
        $metadata: {},
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      }),
    );
    const res = asStructured(await call());
    expect(res.statusCode).toBe(200);
  });

  it('[FR-006] answers 400 when a consent is not accepted', async () => {
    ddb.on(GetCommand).resolves({});
    const res = asStructured(await call({ ...BODY, ageConfirmed: false }));
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it.each([
    [
      'unverified',
      [
        { Name: 'email', Value: 'a@b.fr' },
        { Name: 'email_verified', Value: 'false' },
      ],
    ],
    ['missing', []],
  ])('[NFR-015] answers 401 when the Cognito email is %s', async (_n, attrs) => {
    ddb.on(GetCommand).resolves({});
    cognito.on(AdminGetUserCommand).resolves({ UserAttributes: attrs });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(401);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-015] answers 401 with an ID token', async () => {
    const res = asStructured(await call(BODY, { claims: accessClaims({ token_use: 'id' }) }));
    expect(res.statusCode).toBe(401);
  });

  it('[NFR-011] rate limit scope consents-sub (5 per 15 minutes), 429 beyond', async () => {
    expect(consentsRouteOptions.rateLimit).toEqual([
      { scope: 'consents-sub', key: 'sub', limit: 5, windowSec: 900 },
    ]);
    ddb.on(GetCommand).resolves({});
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 6 } });
    const res = asStructured(await call());
    expect(res.statusCode).toBe(429);
  });

  it('[CL-19] the guard lets a missing profile through on this route (allowWithoutProfile)', () => {
    expect(consentsRouteOptions.allowWithoutProfile).toBe(true);
  });
});
