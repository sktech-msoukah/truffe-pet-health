import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import middy from '@middy/core';
import { mockClient } from 'aws-sdk-client-mock';
import {
  setManifestForTests,
  type LegalManifestEntry,
} from '@truffe-pet-health/shared/legal/manifest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authContext } from './auth-context.ts';
import {
  SUB,
  accessClaims,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from './fixtures.test-helpers.ts';
import {
  SESSION_CACHE_TTL_MS,
  SESSION_EXPIRED_KEY,
  clearSessionCache,
  dynamoProfileReader,
  invalidateSession,
  sessionGuard,
  type ProfileReader,
  type SessionGuardOptions,
} from './session-guard.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './types.ts';

const IAT = 1_764_324_000; // seconds
const VALID_AFTER = new Date((IAT - 60) * 1000).toISOString();
const ACCEPTED = { terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } };
const ACTIVE = { status: 'active', tokensValidAfter: VALID_AFTER, consents: ACCEPTED };

const chain = (options: SessionGuardOptions & { skipAuth?: boolean } = {}) => {
  const { skipAuth, ...guard } = options;
  const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() => ({ statusCode: 200 }));
  if (skipAuth !== true) handler.use(authContext({ public: guard.public === true }));
  return handler.use(sessionGuard(guard));
};
const call = (handler: ReturnType<typeof chain>, event: HttpEvent = jwtEvent()) =>
  handler(event, lambdaContext());

const reader = (profile: Awaited<ReturnType<ProfileReader>>) =>
  vi.fn<ProfileReader>().mockResolvedValue(profile);

const rejection = async (promise: Promise<unknown>) => {
  const err = (await promise.then(
    () => undefined,
    (e: unknown) => e,
  )) as { statusCode?: number; code?: string; messageKey?: string } | undefined;
  return err;
};

beforeEach(() => {
  clearSessionCache();
});

describe('session guard', () => {
  it('[FR-010] [NFR-015] lets an active profile with a fresh token through', async () => {
    const readProfile = reader(ACTIVE);
    await expect(call(chain({ readProfile }))).resolves.toEqual({ statusCode: 200 });
    expect(readProfile).toHaveBeenCalledWith(SUB);
  });

  it('[FR-010] [NFR-015] 401 errors.sessionExpired when the token predates tokensValidAfter', async () => {
    const readProfile = reader({
      ...ACTIVE,
      tokensValidAfter: new Date((IAT + 1) * 1000).toISOString(),
    });
    const err = await rejection(call(chain({ readProfile })));
    expect(err).toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      messageKey: SESSION_EXPIRED_KEY,
    });
    expect(SESSION_EXPIRED_KEY).toBe('errors.sessionExpired');
  });

  it('[FR-010] accepts a token issued exactly at tokensValidAfter', async () => {
    const readProfile = reader({ ...ACTIVE, tokensValidAfter: new Date(IAT * 1000).toISOString() });
    await expect(call(chain({ readProfile }))).resolves.toEqual({ statusCode: 200 });
  });

  it('[FR-010] second precision: a token issued in the same second as the bump is accepted', async () => {
    const readProfile = reader({
      ...ACTIVE,
      tokensValidAfter: new Date(IAT * 1000 + 900).toISOString(),
    });
    await expect(call(chain({ readProfile }))).resolves.toEqual({ statusCode: 200 });
  });

  it('[FR-010] second precision: a token issued in the previous second is rejected', async () => {
    const readProfile = reader({
      ...ACTIVE,
      tokensValidAfter: new Date((IAT + 1) * 1000 + 100).toISOString(),
    });
    const err = await rejection(call(chain({ readProfile })));
    expect(err).toMatchObject({ statusCode: 401, messageKey: SESSION_EXPIRED_KEY });
  });

  it('[FR-003] [NFR-015] 409 TERMS_ACCEPTANCE_REQUIRED (consents_missing) when the profile does not exist', async () => {
    const err = (await rejection(call(chain({ readProfile: reader(undefined) })))) as
      { statusCode?: number; code?: string; details?: unknown } | undefined;
    expect(err).toMatchObject({
      statusCode: 409,
      code: 'TERMS_ACCEPTANCE_REQUIRED',
      details: { reason: 'consents_missing' },
    });
  });

  it('[FR-003] allowWithoutProfile lets a missing profile through (POST /v1/me/consents only)', async () => {
    const res = await call(chain({ readProfile: reader(undefined), allowWithoutProfile: true }));
    expect(res).toEqual({ statusCode: 200 });
  });

  it('[NFR-015] allowWithoutProfile still answers 401 for a non-active profile', async () => {
    const err = await rejection(
      call(
        chain({
          readProfile: reader({ status: 'deleting', tokensValidAfter: VALID_AFTER }),
          allowWithoutProfile: true,
        }),
      ),
    );
    expect(err).toMatchObject({ statusCode: 401 });
  });

  it.each(['deleting', 'suspended', ''])('[NFR-015] 401 when status is "%s"', async (status) => {
    const err = await rejection(call(chain({ readProfile: reader({ ...ACTIVE, status }) })));
    expect(err).toMatchObject({ statusCode: 401, messageKey: SESSION_EXPIRED_KEY });
  });

  it('[NFR-015] 401 when tokensValidAfter is not a date', async () => {
    const err = await rejection(
      call(chain({ readProfile: reader({ ...ACTIVE, tokensValidAfter: 'garbage' }) })),
    );
    expect(err).toMatchObject({ statusCode: 401 });
  });

  it('[NFR-015] 401 when the token has no iat claim', async () => {
    const claims = accessClaims();
    delete claims.iat;
    const err = await rejection(call(chain({ readProfile: reader(ACTIVE) }), jwtEvent({ claims })));
    expect(err).toMatchObject({ statusCode: 401 });
  });

  it('[NFR-015] 401 (no profile read) when there is no auth context', async () => {
    const readProfile = reader(ACTIVE);
    const err = await rejection(call(chain({ readProfile, skipAuth: true })));
    expect(err).toMatchObject({ statusCode: 401, code: 'UNAUTHORIZED' });
    expect(readProfile).not.toHaveBeenCalled();
  });

  it('[PFR-015] does nothing on a public route', async () => {
    const readProfile = reader(undefined);
    await expect(call(chain({ readProfile, public: true }), publicEvent())).resolves.toEqual({
      statusCode: 200,
    });
    expect(readProfile).not.toHaveBeenCalled();
  });

  it('[NFR-015] 503 (fail closed) when the profile read fails', async () => {
    const readProfile = vi.fn<ProfileReader>().mockRejectedValue(new Error('boom'));
    const err = await rejection(call(chain({ readProfile })));
    expect(err).toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
  });

  describe('30-second cache', () => {
    it('[NFR-015] reads the profile once within the TTL, again after it', async () => {
      let nowMs = 1_000_000;
      const readProfile = reader(ACTIVE);
      const handler = chain({ readProfile, now: () => nowMs });
      await call(handler);
      nowMs += SESSION_CACHE_TTL_MS - 1;
      await call(handler);
      expect(readProfile).toHaveBeenCalledTimes(1);
      nowMs += 1;
      await call(handler);
      expect(readProfile).toHaveBeenCalledTimes(2);
    });

    it('[FR-010] invalidateSession(sub) forces the next request to re-read the profile', async () => {
      const readProfile = vi
        .fn<ProfileReader>()
        .mockResolvedValueOnce(ACTIVE)
        .mockResolvedValueOnce({
          ...ACTIVE,
          tokensValidAfter: new Date((IAT + 5) * 1000).toISOString(),
        });
      const handler = chain({ readProfile });
      await expect(call(handler)).resolves.toEqual({ statusCode: 200 });
      invalidateSession(SUB);
      const err = await rejection(call(handler));
      expect(err).toMatchObject({ statusCode: 401, messageKey: SESSION_EXPIRED_KEY });
      expect(readProfile).toHaveBeenCalledTimes(2);
    });

    it('[NFR-015] a missing profile is not cached', async () => {
      const readProfile = vi
        .fn<ProfileReader>()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(ACTIVE);
      const handler = chain({ readProfile });
      expect(await rejection(call(handler))).toMatchObject({ statusCode: 409 });
      await expect(call(handler)).resolves.toEqual({ statusCode: 200 });
    });

    it('[NFR-015] the cache is keyed by sub', async () => {
      const readProfile = reader(ACTIVE);
      const handler = chain({ readProfile });
      await call(handler);
      await call(
        handler,
        jwtEvent({ claims: accessClaims({ sub: '11111111-2222-4333-8444-555555555555' }) }),
      );
      expect(readProfile).toHaveBeenCalledTimes(2);
    });
  });
});

describe('acceptance gate (CL-02, D7)', () => {
  const NOW = Date.parse('2026-12-22T10:00:00Z');
  const ISSUED = Math.floor(NOW / 1000) - 60;
  const event = () => jwtEvent({ claims: accessClaims({ iat: ISSUED, exp: ISSUED + 3600 }) });
  const entry = (docType: LegalManifestEntry['docType'], seq: number, extra = {}) =>
    ({
      docType,
      seq,
      versionLabel: String(seq),
      material: true,
      effectiveAt: '2026-12-01T00:00:00Z',
      ...extra,
    }) as LegalManifestEntry;
  const profile = (consents: Record<string, { seq: number }>) => ({
    status: 'active',
    tokensValidAfter: new Date((ISSUED - 10) * 1000).toISOString(),
    consents,
  });
  const run = (
    consents: Record<string, { seq: number }>,
    options: Partial<SessionGuardOptions> = {},
  ) => call(chain({ readProfile: reader(profile(consents)), now: () => NOW, ...options }), event());

  beforeEach(() => {
    clearSessionCache();
    setManifestForTests([
      entry('terms', 1),
      entry('terms', 2),
      entry('privacy', 1),
      entry('disc1', 1),
    ]);
  });
  afterEach(() => {
    setManifestForTests(undefined);
  });

  it('[FR-029] [US-013] 409 TERMS_ACCEPTANCE_REQUIRED acceptance_pending with the current seq when a material version is not accepted', async () => {
    const err = await rejection(run({ terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } }));
    expect(err).toMatchObject({
      statusCode: 409,
      code: 'TERMS_ACCEPTANCE_REQUIRED',
      details: { reason: 'acceptance_pending', pending: [{ docType: 'terms', seq: 2 }] },
    });
  });

  it('[FR-029] [US-013] a cached acceptance_pending is re-read: an acceptance made elsewhere is allowed at once', async () => {
    const readProfile = vi
      .fn<ProfileReader>()
      .mockResolvedValueOnce(profile({ terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } }))
      .mockResolvedValue(profile({ terms: { seq: 2 }, privacy: { seq: 1 }, disc1: { seq: 1 } }));
    const handler = chain({ readProfile, now: () => NOW });
    expect(await rejection(call(handler, event()))).toMatchObject({ statusCode: 409 });
    await expect(call(handler, event())).resolves.toEqual({ statusCode: 200 });
    expect(readProfile).toHaveBeenCalledTimes(2);
    await call(handler, event());
    expect(readProfile).toHaveBeenCalledTimes(2);
  });

  it('[FR-029] allowPendingAcceptances lets the allow-list routes through', async () => {
    const res = await run(
      { terms: { seq: 1 }, privacy: { seq: 1 } },
      { allowPendingAcceptances: true },
    );
    expect(res).toEqual({ statusCode: 200 });
  });

  it('[FR-029] a non-material new version does not gate', async () => {
    setManifestForTests([
      entry('terms', 1),
      entry('terms', 2, { material: false }),
      entry('privacy', 1),
      entry('disc1', 1),
    ]);
    await expect(
      run({ terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } }),
    ).resolves.toEqual({ statusCode: 200 });
  });

  it('[FR-029] a version whose effectiveAt is in the future does not gate', async () => {
    setManifestForTests([
      entry('terms', 1),
      entry('terms', 2, { effectiveAt: '2027-01-01T00:00:00Z' }),
      entry('privacy', 1),
      entry('disc1', 1),
    ]);
    await expect(
      run({ terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } }),
    ).resolves.toEqual({ statusCode: 200 });
  });

  it('[FR-031] [US-014] DISC-1 missing from the consents gates with docType disc1', async () => {
    const err = await rejection(run({ terms: { seq: 2 }, privacy: { seq: 1 } }));
    expect(err).toMatchObject({
      statusCode: 409,
      details: { reason: 'acceptance_pending', pending: [{ docType: 'disc1', seq: 1 }] },
    });
  });

  it('[FR-029] [NFR-015] a disabled account answers 401 before the gate', async () => {
    const err = await rejection(
      call(
        chain({
          readProfile: reader({ ...profile({}), status: 'disabled' }),
          now: () => NOW,
        }),
        event(),
      ),
    );
    expect(err).toMatchObject({ statusCode: 401 });
  });

  it('[FR-029] the gate is evaluated at each request on the cached profile (clock moves)', async () => {
    let clock = Date.parse('2026-11-30T00:00:00Z');
    const readProfile = reader(profile({ terms: { seq: 1 }, privacy: { seq: 1 } }));
    const handler = chain({ readProfile, now: () => clock });
    // Before effectiveAt of every version: nothing is pending.
    await expect(call(handler, event())).resolves.toEqual({ statusCode: 200 });
    clock = NOW;
    const err = await rejection(call(handler, event()));
    expect(err).toMatchObject({ statusCode: 409 });
  });
});

describe('dynamoProfileReader', () => {
  const ddb = mockClient(DynamoDBDocumentClient);
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}));

  beforeEach(() => {
    ddb.reset();
  });

  it('[NFR-015] GetItem on USER#<sub> / PROFILE of the main table with a three-field projection', async () => {
    ddb.on(GetCommand).resolves({ Item: ACTIVE });
    await expect(dynamoProfileReader(client, 'main-table')(SUB)).resolves.toEqual(ACTIVE);
    const input = ddb.commandCalls(GetCommand)[0]?.args[0].input;
    expect(input).toMatchObject({
      TableName: 'main-table',
      Key: { PK: `USER#${SUB}`, SK: 'PROFILE' },
      ProjectionExpression: '#s, tokensValidAfter, consents',
    });
  });

  it('[NFR-015] returns undefined when there is no item', async () => {
    ddb.on(GetCommand).resolves({});
    await expect(dynamoProfileReader(client, 'main-table')(SUB)).resolves.toBeUndefined();
  });

  it('[NFR-015] maps missing or non-string fields to values the guard rejects', async () => {
    ddb.on(GetCommand).resolves({ Item: { status: 3 } });
    await expect(dynamoProfileReader(client, 'main-table')(SUB)).resolves.toEqual({
      status: '',
      tokensValidAfter: '',
      consents: {},
    });
  });

  it('[NFR-015] fails when MAIN_TABLE_NAME is not set', async () => {
    vi.stubEnv('MAIN_TABLE_NAME', '');
    await expect(dynamoProfileReader(client)(SUB)).rejects.toThrow('MAIN_TABLE_NAME');
    vi.unstubAllEnvs();
  });
});
