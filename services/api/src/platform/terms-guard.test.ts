// DISC-2 is not a gate of the FR-029 acceptance middleware [US-044] [FR-124] (007 CL-03, D15).
import middy from '@middy/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authContext } from './middleware/auth-context.ts';
import { jwtEvent, lambdaContext } from './middleware/fixtures.test-helpers.ts';
import { clearSessionCache, sessionGuard, type ProfileReader } from './middleware/session-guard.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './middleware/types.ts';
import { pendingAcceptances } from '@truffe-pet-health/shared/legal/resolve';

const IAT = 1_764_324_000;
const VALID_AFTER = new Date((IAT - 60) * 1000).toISOString();

beforeEach(() => clearSessionCache());
afterEach(() => clearSessionCache());

describe('terms guard and disc2', () => {
  it('[FR-124] a user with terms, privacy and disc1 but no disc2 passes the gate', async () => {
    const reader = vi.fn<ProfileReader>().mockResolvedValue({
      status: 'active',
      tokensValidAfter: VALID_AFTER,
      consents: { terms: { seq: 1 }, privacy: { seq: 1 }, disc1: { seq: 1 } },
    });
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() => ({
      statusCode: 200,
    }))
      .use(authContext({ public: false }))
      .use(sessionGuard({ readProfile: reader }));
    const res = await handler(jwtEvent(), lambdaContext());
    expect(res).toMatchObject({ statusCode: 200 });
  });

  it('[FR-124] pending acceptances never list disc2, even for an empty consents map', () => {
    const pending = pendingAcceptances({}, new Date('2027-01-15T00:00:00Z'));
    expect(pending.map((p) => p.docType).sort()).toEqual(['disc1', 'privacy', 'terms']);
  });
});
