import { DeletionAcceptedSchema } from '@truffe-pet-health/shared/api/account';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  acknowledgePending,
  adminAttributes,
  api,
  apiSignUp,
  cleanupUser,
  createCodeSource,
  createConfirmedUser,
  expectTokens,
  newRunId,
  plusAddress,
  pollUntil,
  purgeExecutionStatus,
  randomPassword,
  resolveRuntime,
  srpSignIn,
  userItems,
  type CodeSource,
  type IdentityRuntime,
  type SessionUser,
} from './helpers.ts';

/**
 * [US-011] [FR-023] [FR-024] [FR-025] [FR-027] [NFR-019] Deletion acceptance on dev (T053, part 2). Run in T061.
 *
 * Opt-in: RUN_ACCEPTANCE=1 (same variables and maintainer credentials as account.acceptance.test.ts; the `aws` CLI
 * must be on the PATH for the Step Functions lookup). ONE user (C) plus its re-sign-up on the same address:
 * 2 Cognito emails (sign-up + re-sign-up), one more SES confirmation email that is not a Cognito email.
 * Together with account.acceptance.test.ts: 2 users and 4 Cognito emails per run (budget <= 3 users / 4 emails).
 * Purge polls are >= 3 minutes (data-model F-07: the dev table is on low provisioned capacity).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) {
  console.warn(
    '[T053] deletion acceptance skipped: set RUN_ACCEPTANCE=1 (see tests/acceptance/account/helpers.ts).',
  );
}

const PURGE_TIMEOUT_MS = 5 * 60_000; // >= 3 min (F-07), with margin
const REVOKE_TIMEOUT_MS = 30_000;

describe.skipIf(!enabled)(
  'deletion acceptance (dev)',
  { timeout: PURGE_TIMEOUT_MS + 120_000 },
  () => {
    let rt: IdentityRuntime;
    let codes: CodeSource;
    let c: SessionUser;
    let emailBase = '';
    let runId = '';
    let requestedAt = new Date();
    let sub = '';

    beforeAll(async () => {
      const env = loadIdentityAcceptanceEnv();
      rt = await resolveRuntime(env);
      codes = createCodeSource(env, rt);
      emailBase = env.emailBase;
      runId = newRunId();
      c = await createConfirmedUser(rt, codes, emailBase, runId, 'del');
      sub = c.user.sub ?? '';
      // Deletion is allowed while acceptances are pending; acknowledging keeps the later calls simple.
      await acknowledgePending(rt, c.tokens.accessToken);
    });

    afterAll(async () => {
      if (rt === undefined) return;
      const user = {
        email: plusAddress(emailBase, runId, 'del'),
        password: '',
        ...(c?.user.sub !== undefined && { sub: c.user.sub }),
      };
      await cleanupUser(rt, user).catch((e: unknown) =>
        console.error(`[T053] cleanup failed for run ${runId}: ${(e as Error).message}`),
      );
    });

    it('[FR-023] wrong password: 400 INVALID_CREDENTIALS and nothing changes', async () => {
      const res = await api<{ code?: string }>(rt, 'POST', '/v1/me/deletion', {
        token: c.tokens.accessToken,
        body: { password: 'Wrong-password-1', confirm: true },
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
      expect((await api(rt, 'GET', '/v1/me/session', { token: c.tokens.accessToken })).status).toBe(
        200,
      );
      expect((await adminAttributes(rt, c.user.email)).sub).toBe(sub);
    });

    it('[FR-023] missing confirmation is 400 VALIDATION_FAILED', async () => {
      const res = await api<{ code?: string }>(rt, 'POST', '/v1/me/deletion', {
        token: c.tokens.accessToken,
        body: { password: c.user.password },
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    });

    it('[FR-023] [FR-024] right password: 202, the old token is refused within 30 s', async () => {
      requestedAt = new Date();
      const res = await api(rt, 'POST', '/v1/me/deletion', {
        token: c.tokens.accessToken,
        body: { password: c.user.password, confirm: true },
      });
      expect(res.status).toBe(202);
      DeletionAcceptedSchema.parse(res.body);
      await pollUntil(
        'old access token refused (401)',
        async () =>
          (await api(rt, 'GET', '/v1/me/session', { token: c.tokens.accessToken })).status === 401
            ? true
            : undefined,
        REVOKE_TIMEOUT_MS,
        2_000,
      );
    });

    it('[FR-024] sign-in is impossible and the Cognito user disappears (identity unit runs first)', async () => {
      await pollUntil(
        'Cognito user gone',
        async () => {
          try {
            await adminAttributes(rt, c.user.email);
            return undefined;
          } catch (e) {
            return (e as { name?: string }).name === 'UserNotFoundException' ? true : undefined;
          }
        },
        PURGE_TIMEOUT_MS,
        5_000,
      );
      expect((await srpSignIn(rt, c.user.email, c.user.password)).kind).toBe('error');
    });

    it('[FR-024] the account-purge execution ends SUCCEEDED (poll >= 3 min, F-07)', async () => {
      const execution = await pollUntil(
        'account-purge execution SUCCEEDED',
        async () => {
          const e = await purgeExecutionStatus(rt, new Date(requestedAt.getTime() - 5_000));
          if (e === undefined || e.status === 'RUNNING') return undefined;
          if (e.status !== 'SUCCEEDED')
            throw new Error(`Purge execution ${e.name} ended ${e.status}`);
          return e;
        },
        PURGE_TIMEOUT_MS,
        10_000,
      );
      expect(execution.status).toBe('SUCCEEDED');
    });

    it('[FR-024] [NFR-019] no USER#<sub> item remains', async () => {
      await pollUntil(
        'USER partition empty',
        async () => ((await userItems(rt, sub)).length === 0 ? true : undefined),
        PURGE_TIMEOUT_MS,
        10_000,
      );
    });

    it('[FR-027] evidence keeps only requestedAt, completedAt, trigger, expiresAt (no sub, no email)', async () => {
      // The evidence key is an HMAC the suite does not hold: scan the (small) dev table for this run's item.
      const res = await rt.ddb.send(
        new ScanCommand({
          TableName: rt.tableName,
          FilterExpression: 'begins_with(PK, :p) AND requestedAt >= :t',
          ExpressionAttributeValues: {
            ':p': 'DELETION#',
            ':t': new Date(requestedAt.getTime() - 5_000).toISOString(),
          },
        }),
      );
      const items = (res.Items ?? []) as Record<string, unknown>[];
      expect(items.length).toBeGreaterThanOrEqual(1);
      const evidence = items[0] ?? {};
      for (const required of ['requestedAt', 'completedAt', 'trigger', 'expiresAt']) {
        expect(evidence[required], required).toBeDefined();
      }
      expect(evidence.trigger).toBe('user');
      for (const forbidden of ['pendingSub', 'deletionId', 'GSI2PK', 'GSI2SK', 'sub', 'email']) {
        expect(evidence[forbidden], forbidden).toBeUndefined();
      }
      const flat = JSON.stringify(evidence);
      expect(flat).not.toContain(sub);
      expect(flat).not.toContain(c.user.email);
    });

    it('[FR-025] the same address can sign up again (then cleaned up)', async () => {
      const again = { email: c.user.email, password: randomPassword() } as {
        email: string;
        password: string;
        sub?: string;
      };
      expect(await apiSignUp(rt, again)).toBe(202);
      await codes.confirm(again.email);
      const tokens = expectTokens(await srpSignIn(rt, again.email, again.password));
      const session = await api<{ sub?: string }>(rt, 'GET', '/v1/me/session', {
        token: tokens.accessToken,
      });
      expect(session.status).toBe(200);
      expect(session.body.sub).not.toBe(sub); // a new identity
      if (session.body.sub !== undefined) again.sub = session.body.sub;
      await cleanupUser(rt, again);
    });
  },
);
