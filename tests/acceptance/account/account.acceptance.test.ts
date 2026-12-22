import {
  EmailChangeAcceptedSchema,
  PreferencesSchema,
  type PreferencesUpdate,
} from '@truffe-pet-health/shared/api/account';
import { SessionResponseSchema } from '@truffe-pet-health/shared/api/me';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import { registerExportSuite } from './export.acceptance.suite.ts';
import {
  acknowledgePending,
  adminAttributes,
  api,
  cleanupUser,
  createCodeSource,
  createConfirmedUser,
  expectTokens,
  invokeAccountJobs,
  newRunId,
  p95,
  plusAddress,
  pollUntil,
  resolveRuntime,
  srpSignIn,
  userItems,
  type IdentityRuntime,
  type SessionUser,
} from './helpers.ts';

/**
 * [US-008] [US-009] [US-010] [US-013] [US-014] [FR-016] [FR-018] [FR-020] [FR-021] [FR-022] [FR-029] [FR-031]
 * [FR-215] [NFR-001] [NFR-019] Account acceptance on dev (T053, part 1: gate, preferences, email change, export,
 * inactivity, latency). Written for the dev deployment of 002 and run in T061.
 *
 * Opt-in: skipped unless RUN_ACCEPTANCE=1. Needs SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION, ACCEPTANCE_EMAIL_BASE and
 * maintainer credentials (AWS_PROFILE, operator policy: AdminConfirmSignUp, AdminGetUser, AdminDeleteUser, DynamoDB,
 * lambda:InvokeFunction on account-jobs). ONE user (A): 1 sign-up email + 1 email-change email = 2 Cognito emails.
 * The export flow runs on the same user (export.acceptance.suite.ts). Email-change code reading stays manual (T062).
 *
 * WARNING (inactivity phase): `account-jobs` with `asOf` = now + 37 months warns EVERY dev account whose last
 * sign-in month is due at that date, not only user A. Run it on dev only, never on a stage with real users.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn(
    '[T053] account acceptance skipped: set RUN_ACCEPTANCE=1 (see tests/acceptance/account/helpers.ts).',
  );
}

describe.skipIf(!enabled)('account acceptance (dev)', { timeout: 180_000 }, () => {
  let rt: IdentityRuntime;
  let a: SessionUser;
  let emailBase = '';
  let runId = '';
  let created = false;
  const reads: number[] = [];
  const writes: number[] = [];

  const token = (): string => a.tokens.accessToken;

  beforeAll(async () => {
    const env = loadIdentityAcceptanceEnv();
    rt = await resolveRuntime(env);
    emailBase = env.emailBase;
    runId = newRunId();
    a = await createConfirmedUser(rt, createCodeSource(env, rt), emailBase, runId, 'acc');
    created = true;
  });

  afterAll(async () => {
    if (rt === undefined) return;
    const user = created ? a.user : { email: plusAddress(emailBase, runId, 'acc'), password: '' };
    await cleanupUser(rt, user).catch((e: unknown) =>
      console.error(`[T053] cleanup failed for run ${runId}: ${(e as Error).message}`),
    );
  });

  describe('[US-014] DISC-1 gate (FR-031, FR-029)', () => {
    it('a new user has disc1 pending and gated routes answer 409 TERMS_ACCEPTANCE_REQUIRED', async () => {
      const session = SessionResponseSchema.parse(
        (await api(rt, 'GET', '/v1/me/session', { token: token() })).body,
      );
      expect(session.pendingAcceptances.map((p) => p.docType)).toContain('disc1');
      const gated = await api<{ code?: string }>(rt, 'GET', '/v1/me/preferences', {
        token: token(),
      });
      expect(gated.status).toBe(409);
      expect(gated.body.code).toBe('TERMS_ACCEPTANCE_REQUIRED');
    });

    it('acknowledging clears the gate and the session has no pending item', async () => {
      expect(await acknowledgePending(rt, token())).toBeGreaterThan(0);
      const session = SessionResponseSchema.parse(
        (await api(rt, 'GET', '/v1/me/session', { token: token() })).body,
      );
      expect(session.pendingAcceptances).toEqual([]);
      expect((await api(rt, 'GET', '/v1/me/preferences', { token: token() })).status).toBe(200);
      const consents = (await userItems(rt, a.user.sub ?? '')).filter((i) =>
        String(i.SK).startsWith('CONSENT#disc1'),
      );
      expect(consents.length).toBeGreaterThan(0);
    });
  });

  describe('[US-008] preferences (FR-016)', () => {
    it('round trip with If-Match, stale version 409 VERSION_CONFLICT, language visible in the session', async () => {
      for (let i = 0; i < 4; i += 1) {
        reads.push((await api(rt, 'GET', '/v1/me/preferences', { token: token() })).ms);
      }
      const got = await api(rt, 'GET', '/v1/me/preferences', { token: token() });
      const current = PreferencesSchema.parse(got.body);
      const update: PreferencesUpdate = {
        displayName: 'Claire QA',
        language: current.language === 'en' ? 'fr' : 'en',
        timeZone: 'Europe/Paris',
        homeCountry: 'FR',
        notify: { ...current.notify, weeklyDigest: true },
      };
      const put = await api(rt, 'PUT', '/v1/me/preferences', {
        token: token(),
        body: update,
        headers: { 'if-match': `"v${current.version}"` },
      });
      expect(put.status).toBe(200);
      writes.push(put.ms);
      const saved = PreferencesSchema.parse(put.body);
      expect(saved.version).toBe(current.version + 1);
      expect(saved.displayName).toBe('Claire QA');

      const stale = await api<{ code?: string }>(rt, 'PUT', '/v1/me/preferences', {
        token: token(),
        body: update,
        headers: { 'if-match': `"v${current.version}"` },
      });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('VERSION_CONFLICT');

      const session = SessionResponseSchema.parse(
        (await api(rt, 'GET', '/v1/me/session', { token: token() })).body,
      );
      expect(session.language).toBe(update.language);
      expect((await adminAttributes(rt, a.user.email)).locale).toBe(update.language);
    });
  });

  describe('[US-009] email change, step 1 (FR-018)', () => {
    it('a wrong password is 400 INVALID_CREDENTIALS and changes nothing', async () => {
      const res = await api<{ code?: string }>(rt, 'POST', '/v1/me/email-change', {
        token: token(),
        body: { newEmail: plusAddress(emailBase, runId, 'new'), password: 'Wrong-password-1' },
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    });

    it('right password: 202, the pending change is visible, the old address stays the sign-in name', async () => {
      const res = await api(rt, 'POST', '/v1/me/email-change', {
        token: token(),
        body: { newEmail: plusAddress(emailBase, runId, 'new'), password: a.user.password },
      });
      expect(res.status).toBe(202);
      EmailChangeAcceptedSchema.parse(res.body);
      const prefs = PreferencesSchema.parse(
        (await api(rt, 'GET', '/v1/me/preferences', { token: token() })).body,
      );
      expect(prefs.pendingEmailChange?.newEmailMasked).toBeDefined();
      expect((await adminAttributes(rt, a.user.email)).email).toBe(a.user.email);
      expectTokens(await srpSignIn(rt, a.user.email, a.user.password));
    });
  });

  registerExportSuite({ rt: () => rt, sub: () => a.user.sub ?? '', token });

  describe('[US-013] inactivity (FR-215), clock override through account-jobs', () => {
    const profileOf = async (): Promise<Record<string, unknown> | undefined> =>
      (await userItems(rt, a.user.sub ?? '')).find((i) => i.SK === 'PROFILE');

    it('warn phase with asOf = now + 37 months writes the warning on the profile', async () => {
      const asOf = new Date(Date.now() + 37 * 31 * 86_400_000).toISOString();
      await invokeAccountJobs(rt, { phase: 'inactivity-warn', asOf });
      const profile = await pollUntil(
        'inactivityWarnedAt on PROFILE',
        async () => {
          const p = await profileOf();
          return p?.inactivityWarnedAt === undefined ? undefined : p;
        },
        60_000,
        3_000,
      );
      expect(profile.purgeDueOn).toBeDefined();
    });

    it('a sign-in cancels the warning', async () => {
      expectTokens(await srpSignIn(rt, a.user.email, a.user.password));
      await pollUntil(
        'warning cancelled',
        async () => ((await profileOf())?.inactivityWarnedAt === undefined ? true : undefined),
        60_000,
        3_000,
      );
    });
  });

  describe('[NFR-001] latency (SC-002-009)', () => {
    it('GET routes p95 <= 400 ms and PUT preferences p95 <= 800 ms warm', async () => {
      for (let i = 0; i < 25; i += 1) {
        reads.push((await api(rt, 'GET', '/v1/me/preferences', { token: token() })).ms);
        reads.push((await api(rt, 'GET', '/v1/me/exports', { token: token() })).ms);
      }
      const current = PreferencesSchema.parse(
        (await api(rt, 'GET', '/v1/me/preferences', { token: token() })).body,
      );
      let version = current.version;
      for (let i = 0; i < 10; i += 1) {
        const { version: _v, pendingEmailChange: _p, ...editable } = current;
        const res = await api(rt, 'PUT', '/v1/me/preferences', {
          token: token(),
          body: editable,
          headers: { 'if-match': `"v${version}"` },
        });
        expect(res.status).toBe(200);
        version = PreferencesSchema.parse(res.body).version;
        writes.push(res.ms);
      }
      expect(p95(reads)).toBeLessThanOrEqual(400);
      expect(p95(writes)).toBeLessThanOrEqual(800);
    });
  });
});
