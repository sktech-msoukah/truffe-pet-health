import {
  MfaSetupResponseSchema,
  MfaStateResponseSchema,
  SessionResponseSchema,
} from '@truffe-pet-health/shared/api/me';
import { SignUpAcceptedSchema } from '@truffe-pet-health/shared/api/auth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import { selfOnlyRoutes } from '../cross-account/registry.ts';
import {
  adminAttributes,
  api,
  cleanupUser,
  createCodeSource,
  directCognitoSignUp,
  expectTokens,
  freshTotp,
  newRunId,
  p95,
  plusAddress,
  randomPassword,
  refreshWorks,
  resolveRuntime,
  sleep,
  srpSignIn,
  userItems,
  type AcceptanceUser,
  type CodeSource,
  type IdentityRuntime,
} from './helpers.ts';
import { acknowledgePending } from '../account/helpers.ts';

/**
 * [US-001] [US-002] [US-003] [US-005] [US-006] [US-015] [FR-001] [FR-003] [FR-004] [FR-005] [FR-007] [FR-008]
 * [FR-010] [FR-012] [FR-013] [FR-015] [FR-034] [NFR-001] [NFR-010] [NFR-011] [NFR-015] Identity acceptance, dev.
 *
 * Opt-in: skipped unless RUN_ACCEPTANCE=1. Then needs SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION,
 * ACCEPTANCE_EMAIL_BASE (QA mailbox, OQ-2) and maintainer credentials. ACCEPTANCE_CODE_SOURCE =
 * admin-confirm (default, AdminConfirmSignUp) | file (+ ACCEPTANCE_CODE_FILE). At most 2 users per run (D18),
 * deleted in afterAll. Never run in CI.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn(
    '[T054] identity acceptance skipped: set RUN_ACCEPTANCE=1 (see tests/acceptance/identity/helpers.ts).',
  );
}

const NEUTRAL_FLOOR_MS = 1_000;
const CORRELATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

describe.skipIf(!enabled)('identity acceptance (dev)', { timeout: 180_000 }, () => {
  let rt: IdentityRuntime;
  let codes: CodeSource;
  let emailBase = '';
  let runId = '';
  const created: AcceptanceUser[] = [];
  let userA: AcceptanceUser; // main flow
  let userB: AcceptanceUser; // known-user lockout
  let tokenA = '';
  const latencies: number[] = [];

  const signUpBody = (
    u: AcceptanceUser,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    email: u.email,
    password: u.password,
    acceptTerms: true,
    acceptPrivacy: true,
    ageConfirmed: true,
    locale: 'fr',
    timeZone: 'Europe/Paris',
    ...extra,
  });

  beforeAll(async () => {
    const env = loadIdentityAcceptanceEnv();
    rt = await resolveRuntime(env);
    codes = createCodeSource(env, rt);
    emailBase = env.emailBase;
    runId = newRunId();
    userA = { email: plusAddress(emailBase, runId, 'a'), password: randomPassword() };
    userB = { email: plusAddress(emailBase, runId, 'b'), password: randomPassword() };
  });

  afterAll(async () => {
    if (rt === undefined) return;
    // Users of this run, plus the two addresses even when the sign-up failed half-way.
    const all = [
      ...created,
      ...[userA, userB].filter((u) => u !== undefined && !created.includes(u)),
    ];
    for (const user of all) {
      await cleanupUser(rt, user).catch((e: unknown) =>
        console.error(`[T054] cleanup failed for run ${runId}: ${(e as Error).message}`),
      );
    }
  });

  // ------------------------------------------------------------------------------------------ US-001
  describe('[US-001] sign-up', () => {
    it('[FR-001] [FR-002] [FR-003] invalid bodies are refused with VALIDATION_FAILED and create nothing', async () => {
      const cases: [string, Record<string, unknown>][] = [
        ['weak password', { password: 'short1' }],
        ['terms missing', { acceptTerms: false }],
        ['age missing', { ageConfirmed: false }],
        ['invalid email', { email: 'not-an-email' }],
      ];
      for (const [label, extra] of cases) {
        const res = await api<{ code?: string }>(rt, 'POST', '/v1/auth/sign-up', {
          body: signUpBody(userA, extra),
        });
        expect(res.status, label).toBe(400);
        expect(res.body.code, label).toBe('VALIDATION_FAILED');
      }
    });

    it('[FR-003] [FR-005] direct Cognito SignUp (no API nonce) is rejected', async () => {
      const probe = plusAddress(emailBase, runId, 'direct');
      expect(await directCognitoSignUp(rt, probe, randomPassword())).toBe(
        'UserLambdaValidationException',
      );
    });

    it('[FR-001] [FR-006] [NFR-011] sign-up through the API answers 202, neutral, with a 1 s floor', async () => {
      created.push(userA);
      const res = await api(rt, 'POST', '/v1/auth/sign-up', { body: signUpBody(userA) });
      expect(res.status).toBe(202);
      expect(SignUpAcceptedSchema.safeParse(res.body).success).toBe(true);
      expect(res.headers.get('x-correlation-id') ?? '').toMatch(CORRELATION_ID);
      expect(res.ms).toBeGreaterThanOrEqual(NEUTRAL_FLOOR_MS - 50);
    });

    it('[US-002] [FR-004] an unconfirmed account cannot sign in', async () => {
      const outcome = await srpSignIn(rt, userA.email, userA.password);
      expect(outcome.kind).toBe('error');
      if (outcome.kind === 'error') expect(outcome.code).toBe('UserNotConfirmedException');
    });

    it('[FR-004] [FR-034] confirmation (code source) activates the account; PROFILE + 3 CONSENT items exist', async () => {
      await codes.confirm(userA.email);
      const tokens = expectTokens(await srpSignIn(rt, userA.email, userA.password));
      tokenA = tokens.accessToken;
      const session = await api(rt, 'GET', '/v1/me/session', { token: tokenA });
      expect(session.status).toBe(200);
      const parsed = SessionResponseSchema.parse(session.body);
      userA.sub = parsed.sub;
      expect(parsed.language).toBe('fr'); // FR-006: account language = interface language at sign-up
      expect((await adminAttributes(rt, userA.email)).locale).toBe('fr');

      const items = await userItems(rt, parsed.sub);
      expect(items.some((i) => i.SK === 'PROFILE')).toBe(true);
      const consents = items.filter((i) => String(i.SK).startsWith('CONSENT#'));
      expect(consents.map((c) => String(c.SK).split('#')[1]).sort()).toEqual([
        'age15',
        'privacy',
        'terms',
      ]);
      // The web client acknowledges the pending documents (DISC-1) first; the guard answers 409 until then (MFA, password).
      await acknowledgePending(rt, tokenA);
    });

    it('[FR-005] existing email: same status and body as a new sign-up, >= 1 s, no second account', async () => {
      const res = await api(rt, 'POST', '/v1/auth/sign-up', {
        body: signUpBody(userA, { password: randomPassword() }),
      });
      expect(res.status).toBe(202);
      expect(SignUpAcceptedSchema.safeParse(res.body).success).toBe(true);
      expect(res.ms).toBeGreaterThanOrEqual(NEUTRAL_FLOOR_MS - 50);
      // Original password still works: nothing was overwritten, no second account.
      expect((await srpSignIn(rt, userA.email, userA.password)).kind).toBe('tokens');
    });
  });

  // ------------------------------------------------------------------------------------------ US-003
  describe('[US-003] sign-in, errors and lockout', () => {
    it('[FR-008] wrong password and unknown email give the same generic error', async () => {
      const wrong = await srpSignIn(rt, userA.email, randomPassword());
      const unknown = await srpSignIn(
        rt,
        plusAddress(emailBase, runId, 'ghost1'),
        randomPassword(),
      );
      expect(wrong.kind).toBe('error');
      expect(unknown.kind).toBe('error');
      if (wrong.kind === 'error' && unknown.kind === 'error') {
        expect(wrong.code).toBe(unknown.code);
        expect(wrong.message).toBe(unknown.message);
      }
    });

    it('[FR-008] [NFR-011] known user: the 6th attempt after 5 failures is refused even with the right password', async () => {
      created.push(userB);
      const res = await api(rt, 'POST', '/v1/auth/sign-up', { body: signUpBody(userB) });
      expect(res.status).toBe(202);
      await codes.confirm(userB.email);
      for (let i = 0; i < 5; i += 1) {
        expect((await srpSignIn(rt, userB.email, randomPassword())).kind).toBe('error');
      }
      const locked = await srpSignIn(rt, userB.email, userB.password);
      expect(locked.kind).toBe('error');
    });

    it('[FR-008] [SC-003] unknown email: locked out the same way, with the same message as a locked known user', async () => {
      const ghost = plusAddress(emailBase, runId, 'ghost2');
      let last = await srpSignIn(rt, ghost, randomPassword());
      for (let i = 0; i < 5; i += 1) last = await srpSignIn(rt, ghost, randomPassword());
      const knownLocked = await srpSignIn(rt, userB.email, userB.password);
      expect(last.kind).toBe('error');
      expect(knownLocked.kind).toBe('error');
      if (last.kind === 'error' && knownLocked.kind === 'error') {
        expect(last.code).toBe(knownLocked.code);
        expect(last.message).toBe(knownLocked.message);
      }
    });
  });

  // ------------------------------------------------------------------------------------------ US-015
  describe('[US-015] language', () => {
    it('[FR-033] [FR-034] PUT /v1/me/language en updates PROFILE and the Cognito locale (custom-message input)', async () => {
      const res = await api(rt, 'PUT', '/v1/me/language', {
        token: tokenA,
        body: { language: 'en' },
      });
      expect(res.status).toBe(200);
      expect(SessionResponseSchema.parse(res.body).language).toBe('en');
      expect((await adminAttributes(rt, userA.email)).locale).toBe('en');
      const bad = await api(rt, 'PUT', '/v1/me/language', {
        token: tokenA,
        body: { language: 'de' },
      });
      expect(bad.status).toBe(400);
    });
  });

  // ------------------------------------------------------------------------------------------ US-005
  describe('[US-005] password change', () => {
    it('[FR-012] wrong current password: 400 INVALID_CREDENTIALS; new password must satisfy the rules', async () => {
      const newPassword = randomPassword();
      const wrong = await api<{ code?: string }>(rt, 'POST', '/v1/me/password', {
        token: tokenA,
        body: { currentPassword: randomPassword(), newPassword },
      });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      const weak = await api<{ code?: string }>(rt, 'POST', '/v1/me/password', {
        token: tokenA,
        body: { currentPassword: userA.password, newPassword: 'short1' },
      });
      expect(weak.status).toBe(400);
      expect(weak.body.code).toBe('VALIDATION_FAILED');
    });

    it('[FR-012] correct current password: 204, old password stops working, new one works', async () => {
      const oldPassword = userA.password;
      const newPassword = randomPassword();
      const res = await api(rt, 'POST', '/v1/me/password', {
        token: tokenA,
        body: { currentPassword: oldPassword, newPassword },
      });
      expect(res.status).toBe(204);
      userA.password = newPassword;
      expect((await srpSignIn(rt, userA.email, oldPassword)).kind).toBe('error');
      expect((await srpSignIn(rt, userA.email, newPassword)).kind).toBe('tokens');
    });

    it('[FR-010] [NFR-015] sign-out-all: the other session gets 401 within 30 s and its refresh token fails', async () => {
      const s1 = expectTokens(await srpSignIn(rt, userA.email, userA.password));
      const s2 = expectTokens(await srpSignIn(rt, userA.email, userA.password));
      expect((await api(rt, 'GET', '/v1/me/session', { token: s2.accessToken })).status).toBe(200);
      const out = await api(rt, 'POST', '/v1/me/sign-out-all', { token: s1.accessToken });
      expect(out.status).toBe(204);
      const deadline = Date.now() + 30_000;
      let status = 200;
      while (Date.now() < deadline && status !== 401) {
        status = (await api(rt, 'GET', '/v1/me/session', { token: s2.accessToken })).status;
        if (status !== 401) await sleep(2_000);
      }
      expect(status).toBe(401); // SC-004: effective within 30 s
      expect(await refreshWorks(rt, s2.refreshToken)).toBe(false);
      expect(await refreshWorks(rt, s1.refreshToken)).toBe(false);
      tokenA = expectTokens(await srpSignIn(rt, userA.email, userA.password)).accessToken;
    });
  });

  // ------------------------------------------------------------------------------------------ US-006
  describe('[US-006] TOTP MFA', () => {
    let secret = '';
    let lastCode = '';

    it('[FR-013] enable: POST /v1/me/mfa/setup returns the secret, /mfa/enable verifies the first code', async () => {
      const setup = await api(rt, 'POST', '/v1/me/mfa/setup', {
        token: tokenA,
        body: { password: userA.password },
      });
      expect(setup.status).toBe(200);
      secret = MfaSetupResponseSchema.parse(setup.body).secretCode;
      lastCode = await freshTotp(secret);
      const enable = await api(rt, 'POST', '/v1/me/mfa/enable', {
        token: tokenA,
        body: { password: userA.password, code: lastCode },
      });
      expect(enable.status).toBe(200);
      expect(MfaStateResponseSchema.parse(enable.body)).toEqual({
        mfaEnabled: true,
        changed: true,
      });
      const again = await api<{ code?: string }>(rt, 'POST', '/v1/me/mfa/setup', {
        token: tokenA,
        body: { password: userA.password },
      });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('MFA_ALREADY_ENABLED');
    });

    it('[FR-013] sign-in now requires a code; a wrong code is refused; a valid code succeeds', async () => {
      const first = await srpSignIn(rt, userA.email, userA.password);
      expect(first.kind).toBe('totp');
      if (first.kind !== 'totp') return;
      const wrong = await first.complete(lastCode === '000000' ? '111111' : '000000');
      expect(wrong.kind).toBe('error');
      const second = await srpSignIn(rt, userA.email, userA.password);
      if (second.kind !== 'totp') throw new Error('MFA challenge expected');
      lastCode = await freshTotp(secret, lastCode);
      const ok = await second.complete(lastCode);
      tokenA = expectTokens(ok).accessToken;
    });

    it('[FR-015] disable without a code or with a wrong code is refused and MFA stays enabled', async () => {
      const noCode = await api<{ code?: string }>(rt, 'POST', '/v1/me/mfa/disable', {
        token: tokenA,
        body: { password: userA.password },
      });
      expect(noCode.status).toBe(400);
      expect(noCode.body.code).toBe('VALIDATION_FAILED');
      const wrong = await api<{ code?: string }>(rt, 'POST', '/v1/me/mfa/disable', {
        token: tokenA,
        body: { password: userA.password, code: lastCode === '000000' ? '111111' : '000000' },
      });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      expect((await srpSignIn(rt, userA.email, userA.password)).kind).toBe('totp'); // still enforced
    });

    it('[FR-015] disable with password + current code succeeds', async () => {
      lastCode = await freshTotp(secret, lastCode);
      const res = await api(rt, 'POST', '/v1/me/mfa/disable', {
        token: tokenA,
        body: { password: userA.password, code: lastCode },
      });
      expect(res.status).toBe(200);
      expect(MfaStateResponseSchema.parse(res.body)).toEqual({ mfaEnabled: false, changed: true });
      tokenA = expectTokens(await srpSignIn(rt, userA.email, userA.password)).accessToken;
    });
  });

  // ------------------------------------------------------------------------------------------ NFR-010 / NFR-001
  describe('[NFR-010] [NFR-001] self-only routes and latency', () => {
    it('[NFR-010] 001 JWT routes need a token and ignore a smuggled sub', async () => {
      expect(selfOnlyRoutes.length).toBeGreaterThan(0);
      expect((await api(rt, 'GET', '/v1/me/session')).status).toBe(401);
      const res = await api(rt, 'PUT', '/v1/me/language', {
        token: tokenA,
        body: { language: 'en', sub: '00000000-0000-4000-8000-000000000000' },
      });
      expect(res.status).toBe(400); // strict schema: unknown keys refused, never trusted
    });

    it('[NFR-001] [SC-009] GET /v1/me/session p95 <= 400 ms warm', async () => {
      for (let i = 0; i < 3; i += 1) await api(rt, 'GET', '/v1/me/session', { token: tokenA });
      for (let i = 0; i < 30; i += 1) {
        latencies.push((await api(rt, 'GET', '/v1/me/session', { token: tokenA })).ms);
      }
      expect(p95(latencies)).toBeLessThanOrEqual(400);
    });

    it('[NFR-001] [SC-009] PUT /v1/me/language p95 <= 800 ms warm', async () => {
      const samples: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const res = await api(rt, 'PUT', '/v1/me/language', {
          token: tokenA,
          body: { language: 'en' },
        });
        expect(res.status).toBe(200);
        samples.push(res.ms);
      }
      expect(p95(samples)).toBeLessThanOrEqual(800);
    });
  });
});
