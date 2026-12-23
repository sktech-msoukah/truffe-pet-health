import {
  AdminAddUserToGroupCommand,
  AdminRemoveUserFromGroupCommand,
  GetGroupCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  AdminMeSchema,
  AuditPageSchema,
  SetRolesResponseSchema,
  UserMetadataSchema,
} from '@truffe-pet-health/shared/api/admin';
import { MfaSetupResponseSchema } from '@truffe-pet-health/shared/api/me';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  acknowledgePending,
  api,
  cleanupUser,
  createCodeSource,
  createConfirmedUser,
  expectTokens,
  freshTotp,
  newRunId,
  plusAddress,
  pollUntil,
  refreshAccessToken,
  resolveRuntime,
  srpSignIn,
  type IdentityRuntime,
  type SessionUser,
} from '../account/helpers.ts';

/**
 * [US-007] [US-065] [US-066] [FR-014] [FR-190] [FR-191] [FR-192] [FR-193] [FR-194] [FR-195] Back office acceptance
 * on dev (T054). Written now, run in T061 after 002 is deployed.
 *
 * PRECONDITION (owner question OQ-7, runbook T060): the Cognito groups `support` and `admin` exist and the maintainer
 * profile (AWS_PROFILE, operator policy of T008) may call AdminAddUserToGroup / AdminRemoveUserFromGroup. Confirm
 * it by setting ACCEPTANCE_STAFF_BOOTSTRAP=1. Without it the suite is skipped with a message: no staff account is
 * ever assumed. The staff user is created by the suite and put in the groups with the maintainer credentials, so
 * no permanent staff credential is needed for the run.
 *
 * Opt-in: RUN_ACCEPTANCE=1 + the 001 variables (SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION, ACCEPTANCE_EMAIL_BASE).
 * Budget: 2 users (staff S, target T) = 2 Cognito sign-up emails. Run it once, after account.acceptance (T061).
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = process.env.ACCEPTANCE_STAFF_BOOTSTRAP?.trim() === '1';
if (!enabled) {
  console.warn(
    '[T054] admin acceptance skipped: set RUN_ACCEPTANCE=1 (see tests/acceptance/account/helpers.ts).',
  );
} else if (!bootstrapped) {
  console.warn(
    '[T054] admin acceptance skipped: no staff bootstrap configured. Set ACCEPTANCE_STAFF_BOOTSTRAP=1 once the ' +
      'groups support/admin exist and the maintainer profile may add users to groups (OQ-7, runbook T060).',
  );
}

const ADMIN_ROUTES: readonly (readonly [string, string])[] = [
  ['GET', '/v1/admin/me'],
  ['POST', '/v1/admin/users/search'],
  ['GET', '/v1/admin/users/{id}'],
  ['POST', '/v1/admin/users/{id}/disable'],
  ['POST', '/v1/admin/users/{id}/enable'],
  ['POST', '/v1/admin/users/{id}/resend-verification'],
  ['POST', '/v1/admin/users/{id}/quota-reset'],
  ['POST', '/v1/admin/users/{id}/suppression-clear'],
  ['POST', '/v1/admin/users/{id}/mfa-reset'],
  ['POST', '/v1/admin/users/{id}/deletion'],
  ['PUT', '/v1/admin/users/{id}/roles'],
  ['GET', '/v1/admin/audit'],
];
const REASON = 'QA acceptance run (T054)';
const ROLE_CLOSE_MS = 75_000; // contract: within 60 s, with margin

describe.skipIf(!enabled || !bootstrapped)(
  'back office acceptance (dev)',
  { timeout: 240_000 },
  () => {
    let rt: IdentityRuntime;
    let staff: SessionUser;
    let target: SessionUser;
    let emailBase = '';
    let runId = '';
    let secret = '';
    let lastCode = '';
    let staffToken = '';
    let targetMfaSecret = '';

    const group = async (cmd: 'add' | 'remove', name: string): Promise<void> => {
      const input = { UserPoolId: rt.userPoolId, Username: staff.user.email, GroupName: name };
      await rt.cognito.send(
        cmd === 'add'
          ? new AdminAddUserToGroupCommand(input)
          : new AdminRemoveUserFromGroupCommand(input),
      );
    };

    /** Sign in with TOTP and return a fresh access token carrying the current groups. */
    const staffSignIn = async (): Promise<string> => {
      const outcome = await srpSignIn(rt, staff.user.email, staff.user.password);
      if (outcome.kind !== 'totp') return expectTokens(outcome).accessToken;
      lastCode = await freshTotp(secret, lastCode);
      return expectTokens(await outcome.complete(lastCode)).accessToken;
    };

    beforeAll(async () => {
      const env = loadIdentityAcceptanceEnv();
      rt = await resolveRuntime(env);
      emailBase = env.emailBase;
      runId = newRunId();
      for (const g of ['support', 'admin']) {
        await rt.cognito
          .send(new GetGroupCommand({ UserPoolId: rt.userPoolId, GroupName: g }))
          .catch((e: unknown) => {
            throw new Error(
              `OQ-7 precondition not met: group "${g}" unreadable (${(e as Error).message}). See runbook T060.`,
            );
          });
      }
      const codes = createCodeSource(env, rt);
      staff = await createConfirmedUser(rt, codes, emailBase, runId, 'staff');
      target = await createConfirmedUser(rt, codes, emailBase, runId, 'tgt');
      await acknowledgePending(rt, staff.tokens.accessToken);
      await acknowledgePending(rt, target.tokens.accessToken);
      await group('add', 'support');
      // New sign-in after the group change so that the token carries it.
      staffToken = expectTokens(
        await srpSignIn(rt, staff.user.email, staff.user.password),
      ).accessToken;
    });

    afterAll(async () => {
      if (rt === undefined) return;
      for (const tag of ['staff', 'tgt']) {
        const known = [staff, target].find(
          (u) => u?.user.email === plusAddress(emailBase, runId, tag),
        );
        await cleanupUser(
          rt,
          known?.user ?? { email: plusAddress(emailBase, runId, tag), password: '' },
        ).catch((e: unknown) =>
          console.error(`[T054] cleanup failed for ${tag}, run ${runId}: ${(e as Error).message}`),
        );
      }
    });

    describe('[US-007] [FR-014] [FR-190] access', () => {
      it('staff without MFA gets 404 on /v1/admin/me', async () => {
        expect((await api(rt, 'GET', '/v1/admin/me', { token: staffToken })).status).toBe(404);
      });

      it('a non-staff user gets 404 on every admin route (existence not disclosed)', async () => {
        for (const [method, template] of ADMIN_ROUTES) {
          const path = template.replace('{id}', target.user.sub ?? '');
          const res = await api(rt, method, path, {
            token: target.tokens.accessToken,
            ...(method !== 'GET' && { body: { reason: REASON, email: target.user.email } }),
          });
          expect(res.status, `${method} ${template}`).toBe(404);
        }
      });

      it('after MFA setup (/v1/me/mfa/setup + enable) the staff user gets 200 with its roles', async () => {
        const setup = await api(rt, 'POST', '/v1/me/mfa/setup', {
          token: staffToken,
          body: { password: staff.user.password },
        });
        expect(setup.status).toBe(200);
        secret = MfaSetupResponseSchema.parse(setup.body).secretCode;
        lastCode = await freshTotp(secret);
        const enable = await api(rt, 'POST', '/v1/me/mfa/enable', {
          token: staffToken,
          body: { password: staff.user.password, code: lastCode },
        });
        expect(enable.status).toBe(200);
        staffToken = await staffSignIn();
        const me = await api(rt, 'GET', '/v1/admin/me', { token: staffToken });
        expect(me.status).toBe(200);
        expect(AdminMeSchema.parse(me.body).roles).toEqual(['support']);
      });
    });

    describe('[US-065] [FR-191] [FR-192] search and account actions (support)', () => {
      it('exact email finds one account (metadata only); a partial value is 400 and returns no list', async () => {
        const found = await api(rt, 'POST', '/v1/admin/users/search', {
          token: staffToken,
          body: { email: target.user.email },
        });
        expect(found.status).toBe(200);
        const meta = UserMetadataSchema.parse(found.body);
        expect(meta.userId).toBe(target.user.sub);
        expect(JSON.stringify(found.body)).not.toContain(target.user.email);
        const partial = await api<{ code?: string }>(rt, 'POST', '/v1/admin/users/search', {
          token: staffToken,
          body: { email: target.user.email.split('@')[0]?.replace(/\+.*/, '') },
        });
        expect(partial.status).toBe(400);
        expect(partial.body.code).toBe('VALIDATION_FAILED');
      });

      it('disable without a reason is 400; with a reason the target cannot sign in; enable restores it', async () => {
        const path = `/v1/admin/users/${target.user.sub}`;
        const noReason = await api(rt, 'POST', `${path}/disable`, { token: staffToken, body: {} });
        expect(noReason.status).toBe(400);
        const disabled = await api(rt, 'POST', `${path}/disable`, {
          token: staffToken,
          body: { reason: REASON },
        });
        expect(disabled.status).toBe(200);
        expect(UserMetadataSchema.parse(disabled.body).status).toBe('disabled');
        expect((await srpSignIn(rt, target.user.email, target.user.password)).kind).toBe('error');
        const enabledRes = await api(rt, 'POST', `${path}/enable`, {
          token: staffToken,
          body: { reason: REASON },
        });
        expect(enabledRes.status).toBe(200);
        target.tokens = expectTokens(await srpSignIn(rt, target.user.email, target.user.password)); // disable revoked the old tokens
      });

      it('[FR-014] MFA reset needs the attestation; with it the target loses MFA', async () => {
        const t = target.tokens.accessToken;
        const setup = await api(rt, 'POST', '/v1/me/mfa/setup', {
          token: t,
          body: { password: target.user.password },
        });
        expect(setup.status).toBe(200);
        targetMfaSecret = MfaSetupResponseSchema.parse(setup.body).secretCode;
        const enable = await api(rt, 'POST', '/v1/me/mfa/enable', {
          token: t,
          body: { password: target.user.password, code: await freshTotp(targetMfaSecret) },
        });
        expect(enable.status).toBe(200);
        const path = `/v1/admin/users/${target.user.sub}/mfa-reset`;
        const without = await api(rt, 'POST', path, {
          token: staffToken,
          body: { reason: REASON },
        });
        expect(without.status).toBe(400);
        const reset = await api(rt, 'POST', path, {
          token: staffToken,
          body: { reason: REASON, emailControlVerified: true },
        });
        expect(reset.status).toBe(200);
        expect(UserMetadataSchema.parse(reset.body).mfaEnabled).toBe(false);
      });
    });

    describe('[US-066] [FR-193] [FR-194] roles and audit (admin)', () => {
      it('support gets 404 on the audit', async () => {
        expect((await api(rt, 'GET', '/v1/admin/audit', { token: staffToken })).status).toBe(404);
      });

      it('as admin: self role change is 403; roles of the target change; the audit shows the disable with its reason', async () => {
        await group('add', 'admin');
        staffToken = await staffSignIn();
        const self = await api(rt, 'PUT', `/v1/admin/users/${staff.user.sub}/roles`, {
          token: staffToken,
          body: { roles: ['support', 'admin'], reason: REASON },
        });
        expect(self.status).toBe(403);

        const grant = await api(rt, 'PUT', `/v1/admin/users/${target.user.sub}/roles`, {
          token: staffToken,
          body: { roles: ['support'], reason: REASON },
        });
        expect(grant.status).toBe(200);
        expect(SetRolesResponseSchema.parse(grant.body).roles).toEqual(['support']);
        const revoke = await api(rt, 'PUT', `/v1/admin/users/${target.user.sub}/roles`, {
          token: staffToken,
          body: { roles: [], reason: REASON },
        });
        expect(revoke.status).toBe(200);

        const day = new Date().toISOString().slice(0, 10);
        const audit = await pollUntil(
          'audit entry support.account.disabled',
          async () => {
            const res = await api(
              rt,
              'GET',
              `/v1/admin/audit?target=${encodeURIComponent(`user:${target.user.sub}`)}&from=${day}&to=${day}&limit=50`,
              { token: staffToken },
            );
            expect(res.status).toBe(200);
            const page = AuditPageSchema.parse(res.body);
            return page.items.some((i) => i.action === 'support.account.disabled')
              ? page
              : undefined;
          },
          60_000,
          3_000,
        );
        const entry = audit.items.find((i) => i.action === 'support.account.disabled');
        expect(entry?.reason).toBe(REASON);
        expect(JSON.stringify(audit)).not.toContain(target.user.email);
      });
    });

    describe('[FR-014] [FR-190] MFA is mandatory for staff, role removal closes access', () => {
      it('disabling MFA is refused for staff (409 STAFF_MFA_REQUIRED)', async () => {
        lastCode = await freshTotp(secret, lastCode);
        const res = await api<{ code?: string }>(rt, 'POST', '/v1/me/mfa/disable', {
          token: staffToken,
          body: { password: staff.user.password, code: lastCode },
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('STAFF_MFA_REQUIRED');
      });

      it('removing the roles with the maintainer credentials turns /v1/admin/me into 404 within 60 s', async () => {
        await group('remove', 'admin');
        await group('remove', 'support');
        await pollUntil(
          'admin access closed',
          async () => {
            const token = await refreshAccessToken(rt, staff.tokens.refreshToken).catch(
              () => staffToken,
            );
            return (await api(rt, 'GET', '/v1/admin/me', { token })).status === 404
              ? true
              : undefined;
          },
          ROLE_CLOSE_MS,
          5_000,
        );
      });
    });

    describe('[FR-195] support-triggered deletion', () => {
      it('a support user can start the deletion of the target with the attestation (202); last, as it destroys T', async () => {
        await group('add', 'support');
        staffToken = await staffSignIn();
        const res = await api(rt, 'POST', `/v1/admin/users/${target.user.sub}/deletion`, {
          token: staffToken,
          body: { reason: REASON, requestFromAccountEmail: true },
        });
        expect(res.status).toBe(202);
      });
    });
  },
);
