import { SessionResponseSchema } from '@truffe-pet-health/shared/api/me';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  api,
  apiSignUp,
  cleanupUser,
  createCodeSource,
  dropProfileAndConsents,
  expectTokens,
  newRunId,
  plusAddress,
  randomPassword,
  resolveRuntime,
  srpSignIn,
  subOf,
  userItems,
  waitForAudit,
  type AcceptanceUser,
  type IdentityRuntime,
} from './helpers.ts';

/**
 * [US-002] [FR-003] [NFR-014] Consent recovery acceptance (T084, N1-f, CL-19). Opt-in (RUN_ACCEPTANCE=1), dev only.
 *
 * Deviation: the SIGNUP# item is keyed by the email HMAC (key not held by the suite), so it cannot be deleted before
 * confirmation. The suite confirms normally, then deletes PROFILE + CONSENT# of the user: same end state.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn(
    '[T084] consent-recovery acceptance skipped: set RUN_ACCEPTANCE=1 (see tests/acceptance/identity/helpers.ts).',
  );
}

describe.skipIf(!enabled)('consent recovery acceptance (dev)', { timeout: 180_000 }, () => {
  let rt: IdentityRuntime;
  let user: AcceptanceUser;
  let token = '';

  beforeAll(async () => {
    const env = loadIdentityAcceptanceEnv();
    rt = await resolveRuntime(env);
    user = { email: plusAddress(env.emailBase, newRunId(), 'c'), password: randomPassword() };
    expect(await apiSignUp(rt, user)).toBe(202);
    await createCodeSource(env, rt).confirm(user.email);
    user.sub = await subOf(rt, user.email);
  });

  afterAll(async () => {
    if (rt === undefined || user === undefined) return;
    await cleanupUser(rt, user).catch((e: unknown) =>
      console.error(`[T084] cleanup failed: ${(e as Error).message}`),
    );
  });

  it('[FR-003] with PROFILE and consents lost, session and other JWT routes answer 409 TERMS_ACCEPTANCE_REQUIRED', async () => {
    expect(await dropProfileAndConsents(rt, user.sub ?? '')).toBeGreaterThanOrEqual(4);
    token = expectTokens(await srpSignIn(rt, user.email, user.password)).accessToken;
    const session = await api<{ code?: string; details?: { reason?: string } }>(
      rt,
      'GET',
      '/v1/me/session',
      { token },
    );
    expect(session.status).toBe(409);
    expect(session.body.code).toBe('TERMS_ACCEPTANCE_REQUIRED');
    expect(session.body.details?.reason).toBe('consents_missing');
    const other = await api<{ code?: string }>(rt, 'PUT', '/v1/me/language', {
      token,
      body: { language: 'en' },
    });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('TERMS_ACCEPTANCE_REQUIRED');
  });

  it('[FR-003] [NFR-014] POST /v1/me/consents: 201, PROFILE + 3 CONSENT (first-sign-in), audit, session 200', async () => {
    const bad = await api(rt, 'POST', '/v1/me/consents', {
      token,
      body: { acceptTerms: false, acceptPrivacy: true, ageConfirmed: true, locale: 'fr' },
    });
    expect(bad.status).toBe(400);

    const res = await api(rt, 'POST', '/v1/me/consents', {
      token,
      body: {
        acceptTerms: true,
        acceptPrivacy: true,
        ageConfirmed: true,
        locale: 'fr',
        timeZone: 'Europe/Paris',
      },
    });
    expect(res.status).toBe(201);
    expect(SessionResponseSchema.parse(res.body).sub).toBe(user.sub);

    const items = await userItems(rt, user.sub ?? '');
    expect(items.some((i) => i.SK === 'PROFILE')).toBe(true);
    const consents = items.filter((i) => String(i.SK).startsWith('CONSENT#'));
    expect(consents.map((c) => String(c.SK).split('#')[1]).sort()).toEqual([
      'age15',
      'privacy',
      'terms',
    ]);
    for (const c of consents) expect(c.source).toBe('first-sign-in');
    expect(await waitForAudit(rt, user.sub ?? '', 'auth.consents.recorded')).toBe(true);

    expect((await api(rt, 'GET', '/v1/me/session', { token })).status).toBe(200);
    const again = await api(rt, 'POST', '/v1/me/consents', {
      token,
      body: { acceptTerms: true, acceptPrivacy: true, ageConfirmed: true, locale: 'fr' },
    });
    expect(again.status).toBe(200); // idempotent
  });
});
