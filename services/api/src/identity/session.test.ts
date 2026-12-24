// Tests of GET /v1/me/session [US-003] [US-015] [FR-007] [FR-033] [NFR-015].
import { SessionResponseSchema } from '@truffe-pet-health/shared/api/me';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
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
import { withPlatform } from '../platform/middleware/index.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { getSession } from './session.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const handler = withPlatform(getSession);
const PATH = '/v1/me/session';

const profile = {
  PK: `USER#${SUB}`,
  SK: 'PROFILE',
  status: 'active',
  language: 'en',
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
  createdAt: '2026-12-20T09:05:00.000Z',
  tokensValidAfter: '2026-12-20T09:05:00.000Z',
  consents: {
    terms: { seq: 1, at: 'x' },
    privacy: { seq: 1, at: 'x' },
    disc1: { seq: 1, at: 'x' },
  },
  GSI2PK: 'EMAIL#abc',
};

afterEach(() => expectAllCommandsSafe(ddb));

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('getSession', () => {
  it('[US-003] [FR-007] returns the account snapshot of the caller, nothing else', async () => {
    ddb.on(GetCommand).resolves({ Item: profile });
    const res = asStructured(await handler(jwtEvent({ path: PATH }), lambdaContext()));
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = SessionResponseSchema.parse(bodyOf(res));
    expect(body).toEqual({
      sub: SUB,
      status: 'active',
      language: 'en',
      timeZone: 'Europe/Paris',
      mfaEnabled: false,
      createdAt: '2026-12-20T09:05:00.000Z',
      staffRoles: ['admin', 'support'],
      pendingAcceptances: [],
      mfaResetPending: false,
      emailDeliveryIssue: false,
    });
    const key = ddb.commandCalls(GetCommand)[0]?.args[0].input;
    expect(key?.Key).toEqual({ PK: `USER#${SUB}`, SK: 'PROFILE' });
  });

  it('[FR-029] [US-013] returns exportReady while not expired and mfaResetPending after a support reset', async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    ddb.on(GetCommand).resolves({
      Item: {
        ...profile,
        exportReady: { exportId: 'E1', availableUntil: future },
        mfaResetAt: 'x',
      },
    });
    const body = bodyOf(await handler(jwtEvent({ path: PATH }), lambdaContext()));
    expect(body).toMatchObject({
      exportReady: { exportId: 'E1', availableUntil: future },
      mfaResetPending: true,
    });
  });

  it('[FR-029] omits an expired exportReady; mfaResetPending is false once MFA is on again', async () => {
    ddb.on(GetCommand).resolves({
      Item: {
        ...profile,
        mfaEnabled: true,
        exportReady: { exportId: 'E1', availableUntil: '2020-01-01T00:00:00.000Z' },
        mfaResetAt: 'x',
      },
    });
    const body = bodyOf(await handler(jwtEvent({ path: PATH }), lambdaContext())) as Record<
      string,
      unknown
    >;
    expect(body).not.toHaveProperty('exportReady');
    expect(body.mfaResetPending).toBe(false);
  });

  it('[FR-014] staffRoles come from the token claim only', async () => {
    ddb.on(GetCommand).resolves({ Item: profile });
    const res = await handler(
      jwtEvent({ path: PATH, claims: accessClaims({ 'cognito:groups': '[]' }) }),
      lambdaContext(),
    );
    expect(bodyOf(res)).toMatchObject({ staffRoles: [] });
  });

  it('[FR-029] pendingAcceptances lists a document not yet accepted', async () => {
    ddb.on(GetCommand).resolves({ Item: { ...profile, consents: { terms: { seq: 1 } } } });
    const res = await handler(jwtEvent({ path: PATH }), lambdaContext());
    expect(bodyOf(res)).toMatchObject({
      pendingAcceptances: [
        { docType: 'privacy', seq: 1 },
        { docType: 'disc1', seq: 1 },
      ],
    });
  });

  it('[US-015] [FR-033] returns the account language (fr) so it overrides the browser language', async () => {
    ddb.on(GetCommand).resolves({ Item: { ...profile, language: 'fr', mfaEnabled: true } });
    const res = await handler(jwtEvent({ path: PATH }), lambdaContext());
    expect(bodyOf(res)).toMatchObject({ language: 'fr', mfaEnabled: true });
  });

  it('[NFR-015] answers 401 when the profile does not exist', async () => {
    ddb.on(GetCommand).resolves({});
    const res = asStructured(await handler(jwtEvent({ path: PATH }), lambdaContext()));
    expect(res.statusCode).toBe(401);
    expect(bodyOf(res)).toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('[NFR-015] [FR-007] answers 401 SESSION_EXPIRED (not 500) for a profile that is deleting', async () => {
    ddb.on(GetCommand).resolves({ Item: { ...profile, status: 'deleting' } });
    const res = asStructured(await handler(jwtEvent({ path: PATH }), lambdaContext()));
    expect(res.statusCode).toBe(401);
    expect(bodyOf(res)).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(JSON.stringify(bodyOf(res))).not.toContain('Europe');
  });

  it('[NFR-015] answers 401 with an ID token (before any read)', async () => {
    const res = asStructured(
      await handler(
        jwtEvent({ path: PATH, claims: accessClaims({ token_use: 'id' }) }),
        lambdaContext(),
      ),
    );
    expect(res.statusCode).toBe(401);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('[NFR-015] answers 401 when the session guard sees an invalidated session', async () => {
    setDefaultProfileReader(() =>
      Promise.resolve({ status: 'active', tokensValidAfter: '2999-01-01T00:00:00.000Z' }),
    );
    try {
      const res = asStructured(await handler(jwtEvent({ path: PATH }), lambdaContext()));
      expect(res.statusCode).toBe(401);
      expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
    } finally {
      setDefaultProfileReader(() =>
        Promise.resolve({ status: 'active', tokensValidAfter: '1970-01-01T00:00:00.000Z' }),
      );
    }
  });

  it('[FR-007] answers 500 (no profile data leaked) when the stored profile breaks the contract', async () => {
    ddb.on(GetCommand).resolves({ Item: { ...profile, language: 'de' } });
    const res = asStructured(await handler(jwtEvent({ path: PATH }), lambdaContext()));
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(bodyOf(res))).not.toContain('Europe');
  });

  it('[FR-105] emailDeliveryIssue is true only when the profile email is suppressed (data-model 2.9)', async () => {
    for (const [emailDeliveryStatus, expected] of [
      ['suppressed', true],
      ['delivering', false],
      [undefined, false],
    ] as const) {
      clearSessionCache();
      ddb.on(GetCommand).resolves({ Item: { ...profile, emailDeliveryStatus } });
      const res = asStructured(await handler(jwtEvent({ path: PATH }), lambdaContext()));
      expect(SessionResponseSchema.parse(bodyOf(res)).emailDeliveryIssue).toBe(expected);
    }
  });
});
