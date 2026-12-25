import {
  AssociateSoftwareTokenCommand,
  ChangePasswordCommand,
  DeleteUserCommand,
  GetUserCommand,
  GlobalSignOutCommand,
  SetUserMFAPreferenceCommand,
  UpdateUserAttributesCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { MfaSetupResponseSchema, MfaStateResponseSchema } from '@truffe-pet-health/shared/api/me';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  api,
  apiSignUp,
  cleanupUser,
  cognitoErrorName,
  createCodeSource,
  expectTokens,
  freshTotp,
  newRunId,
  plusAddress,
  randomPassword,
  refreshAccessToken,
  resolveRuntime,
  srpSignIn,
  subOf,
  tokenScopes,
  waitForAudit,
  type AcceptanceUser,
  type IdentityRuntime,
} from './helpers.ts';
import { acknowledgePending } from '../account/helpers.ts';

/**
 * [US-002] [US-005] [US-006] [FR-003] [FR-012] [FR-013] [FR-015] [NFR-009] Scope-down acceptance (T084, A7, CL-20).
 * Opt-in (RUN_ACCEPTANCE=1), dev only, one user, deleted in afterAll. Never run in CI.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn(
    '[T084] scope-down acceptance skipped: set RUN_ACCEPTANCE=1 (see tests/acceptance/identity/helpers.ts).',
  );
}

const ADMIN_SCOPE = 'aws.cognito.signin.user.admin';
/** Cognito answers NotAuthorizedException; a scope error may surface under another name on some SDK paths. */
const REFUSED = ['NotAuthorizedException', 'ForbiddenException'];

describe.skipIf(!enabled)('scope-down acceptance (dev)', { timeout: 180_000 }, () => {
  let rt: IdentityRuntime;
  let user: AcceptanceUser;
  let access = '';
  let refresh = '';

  beforeAll(async () => {
    const env = loadIdentityAcceptanceEnv();
    rt = await resolveRuntime(env);
    user = { email: plusAddress(env.emailBase, newRunId(), 's'), password: randomPassword() };
    expect(await apiSignUp(rt, user)).toBe(202);
    await createCodeSource(env, rt).confirm(user.email);
    user.sub = await subOf(rt, user.email);
    const tokens = expectTokens(await srpSignIn(rt, user.email, user.password));
    access = tokens.accessToken;
    refresh = tokens.refreshToken;
    // The web client always acknowledges the pending documents (DISC-1) first: the guard answers 409 until then.
    await acknowledgePending(rt, access);
  });

  afterAll(async () => {
    if (rt === undefined || user === undefined) return;
    await cleanupUser(rt, user).catch((e: unknown) =>
      console.error(`[T084] cleanup failed: ${(e as Error).message}`),
    );
  });

  describe('[NFR-009] web-client access token has no self-service scope', () => {
    it('scope lacks aws.cognito.signin.user.admin, also after a forced refresh', async () => {
      expect(tokenScopes(access)).not.toContain(ADMIN_SCOPE);
      access = await refreshAccessToken(rt, refresh);
      expect(tokenScopes(access)).not.toContain(ADMIN_SCOPE);
    });

    it('every Cognito self-service call is refused', async () => {
      const calls: [string, () => Promise<unknown>][] = [
        [
          'SetUserMFAPreference',
          () =>
            rt.cognito.send(
              new SetUserMFAPreferenceCommand({
                AccessToken: access,
                SoftwareTokenMfaSettings: { Enabled: false },
              }),
            ),
        ],
        [
          'ChangePassword',
          () =>
            rt.cognito.send(
              new ChangePasswordCommand({
                AccessToken: access,
                PreviousPassword: user.password,
                ProposedPassword: randomPassword(),
              }),
            ),
        ],
        ['DeleteUser', () => rt.cognito.send(new DeleteUserCommand({ AccessToken: access }))],
        ['GlobalSignOut', () => rt.cognito.send(new GlobalSignOutCommand({ AccessToken: access }))],
        [
          'AssociateSoftwareToken',
          () => rt.cognito.send(new AssociateSoftwareTokenCommand({ AccessToken: access })),
        ],
        [
          'UpdateUserAttributes',
          () =>
            rt.cognito.send(
              new UpdateUserAttributesCommand({
                AccessToken: access,
                UserAttributes: [{ Name: 'locale', Value: 'en' }],
              }),
            ),
        ],
        ['GetUser', () => rt.cognito.send(new GetUserCommand({ AccessToken: access }))],
      ];
      for (const [label, call] of calls) {
        const name = await cognitoErrorName(call);
        expect(REFUSED, label).toContain(name);
      }
    });

    it('the refused calls changed nothing: the token still works on the API', async () => {
      expect((await api(rt, 'GET', '/v1/me/session', { token: access })).status).toBe(200);
    });
  });

  describe('[US-005] [FR-012] password change through the API', () => {
    it('wrong current password: 400 INVALID_CREDENTIALS; right one: 204 and audit auth.password.changed', async () => {
      const newPassword = randomPassword();
      const wrong = await api<{ code?: string }>(rt, 'POST', '/v1/me/password', {
        token: access,
        body: { currentPassword: randomPassword(), newPassword },
      });
      expect(wrong.status).toBe(400);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      const ok = await api(rt, 'POST', '/v1/me/password', {
        token: access,
        body: { currentPassword: user.password, newPassword },
      });
      expect(ok.status).toBe(204);
      const old = user.password;
      user.password = newPassword;
      expect((await srpSignIn(rt, user.email, old)).kind).toBe('error');
      access = expectTokens(await srpSignIn(rt, user.email, user.password)).accessToken;
      expect(await waitForAudit(rt, user.sub ?? '', 'auth.password.changed')).toBe(true);
    });
  });

  describe('[US-006] [FR-013] [FR-015] MFA setup, enable, sign-in, disable', () => {
    let secret = '';
    let code = '';

    it('setup -> TOTP code -> enable (audit auth.mfa.enabled); sign-in then asks for a code', async () => {
      const setup = await api(rt, 'POST', '/v1/me/mfa/setup', {
        token: access,
        body: { password: user.password },
      });
      expect(setup.status).toBe(200);
      secret = MfaSetupResponseSchema.parse(setup.body).secretCode;
      code = await freshTotp(secret);
      const enable = await api(rt, 'POST', '/v1/me/mfa/enable', {
        token: access,
        body: { password: user.password, code },
      });
      expect(enable.status).toBe(200);
      expect(MfaStateResponseSchema.parse(enable.body)).toEqual({
        mfaEnabled: true,
        changed: true,
      });
      expect(await waitForAudit(rt, user.sub ?? '', 'auth.mfa.enabled')).toBe(true);

      const outcome = await srpSignIn(rt, user.email, user.password);
      expect(outcome.kind).toBe('totp');
      if (outcome.kind !== 'totp') return;
      code = await freshTotp(secret, code);
      access = expectTokens(await outcome.complete(code)).accessToken;
    });

    it('disable with password + fresh code succeeds (audit auth.mfa.disabled)', async () => {
      code = await freshTotp(secret, code);
      const res = await api(rt, 'POST', '/v1/me/mfa/disable', {
        token: access,
        body: { password: user.password, code },
      });
      expect(res.status).toBe(200);
      expect(MfaStateResponseSchema.parse(res.body)).toEqual({ mfaEnabled: false, changed: true });
      expect(await waitForAudit(rt, user.sub ?? '', 'auth.mfa.disabled')).toBe(true);
      expect((await srpSignIn(rt, user.email, user.password)).kind).toBe('tokens');
    });
  });
});
