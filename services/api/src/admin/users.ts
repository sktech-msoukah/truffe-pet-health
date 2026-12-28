// Back-office user routes [US-065] [US-007] [FR-190] [FR-191] [FR-192] [FR-195] [NFR-010] [NFR-011] [NFR-014]
// (spec CL-17 to CL-19). Roles `support` and `admin` (staff guard: token claim AND live Cognito check, 404 otherwise).
//   POST /v1/admin/users/search                       exact email, `AdminGetUser` (no list, no prefix)
//   GET  /v1/admin/users/{userId}                     metadata by sub
//   POST /v1/admin/users/{userId}/{disable|enable|resend-verification|quota-reset|suppression-clear|mfa-reset|deletion}
// Who acts on whom (CL-19): never on oneself (403 `self_action`); a `support`-only caller cannot act on a staff
// account (403 `target_is_staff`). A meaningless state gives 409 `ACCOUNT_STATE_CONFLICT` (`details.reason`).
// Every action writes an audit entry with the actor roles and the reason. DynamoDB access stays inside USER#*
// (`PROFILE`, `QUOTA#<month>` writes) and RATE#* (limits): the Lambda role has a LeadingKeys condition, no index.
import {
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminSetUserMFAPreferenceCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteSuppressedDestinationCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { z } from 'zod';
import {
  AdminDeletionRequestSchema,
  MfaResetRequestSchema,
  ReasonOnlySchema,
  UserIdParamsSchema,
  UserSearchRequestSchema,
  type ReasonOnly,
} from '@truffe-pet-health/shared/api/admin';
import { DELETION_REQUESTED_STATUS } from '@truffe-pet-health/shared/api/account';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { ATTR, TTL_SECONDS, keys, ttlFrom } from '@truffe-pet-health/shared/model/keys';
import { startAccountDeletion } from '../account/deletion.ts';
import { cognitoClient, resendConfirmationCode } from '../identity/cognito.ts';
import { getMailer } from '../identity/mail/mailer.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { AccountStateConflictError, ForbiddenError, NotFoundError } from '../platform/errors.ts';
import { json, ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import {
  invalidateSession,
  invalidateStaff,
  route,
  type HttpRequest,
  type RateLimitOptions,
} from '../platform/middleware/index.ts';
import { emailHmac } from '../platform/secrets.ts';
import { quotaMonthOf } from '../imports/quota.ts';
import { loadUser, type UserSnapshot } from './user-metadata.ts';

type AuditActionName = (typeof AuditAction)[keyof typeof AuditAction];

const STAFF = { roles: ['support', 'admin'] } as const;

const rate = (
  scope: string,
  limits: { limit: number; windowSec: number },
): readonly RateLimitOptions[] => [{ scope, key: 'sub', ...limits }];

const SEARCH_LIMIT = rate(ACCOUNT_RATE_SCOPES.adminSearch, ACCOUNT_LIMITS.adminSearch);
const READ_LIMIT = rate(ACCOUNT_RATE_SCOPES.adminRead, ACCOUNT_LIMITS.adminRead);
const WRITE_LIMIT = rate(ACCOUNT_RATE_SCOPES.adminWrite, ACCOUNT_LIMITS.adminWrite);

let sesClient: SESv2Client | undefined;
const ses = (): SESv2Client => (sesClient ??= new SESv2Client({}));

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

interface Params {
  userId: string;
}

type Req<TBody> = HttpRequest<Params, undefined, TBody, false>;

const conflict = (reason: string): AccountStateConflictError =>
  new AccountStateConflictError({ details: { reason } });

/** CL-19: nobody acts on themselves; support-only callers cannot act on staff accounts. */
const assertMayAct = (
  req: { auth: { sub: string }; context: { staffRoles?: readonly string[] } },
  target: UserSnapshot,
): void => {
  if (target.userId.toLowerCase() === req.auth.sub.toLowerCase()) {
    throw new ForbiddenError({ details: { reason: 'self_action' } });
  }
  const isAdmin = req.context.staffRoles?.includes('admin') === true;
  if (!isAdmin && target.metadata.roles.length > 0) {
    throw new ForbiddenError({ details: { reason: 'target_is_staff' } });
  }
};

const audit = (
  req: Pick<HttpRequest<unknown, unknown, unknown, false>, 'auth' | 'context' | 'correlationId'>,
  action: AuditActionName,
  targetId: string,
  reason?: string,
): Promise<void> =>
  writeAudit({
    action,
    actorId: req.auth.sub,
    actorRoles: req.context.staffRoles ?? [],
    targetType: 'user',
    targetId,
    correlationId: req.correlationId ?? 'unknown',
    ...(reason !== undefined && { reason }),
  });

/** Conditional `PROFILE` update; a missing profile (unconfirmed account) or a deleting one is left alone. */
async function updateProfile(
  sub: string,
  set: string,
  values: Record<string, unknown>,
  names: Record<string, string> = {},
): Promise<void> {
  const now = new Date().toISOString();
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.userProfile(sub),
        UpdateExpression: `SET ${set}, #u = :now ADD #v :one`,
        ConditionExpression: 'attribute_exists(PK) AND #status <> :deleting',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
          ...names,
        },
        ExpressionAttributeValues: { ...values, ':now': now, ':one': 1, ':deleting': 'deleting' },
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      logger.info('profile update skipped (no profile or deleting)');
      return;
    }
    throw error;
  }
}

/**
 * Common shape of a 200 action: load, who-acts-on-whom, state checks, effect, cache invalidation, audit, fresh view.
 */
async function runAction(
  req: Req<{ reason: string }>,
  action: AuditActionName,
  effect: (target: UserSnapshot, now: string) => Promise<void>,
  check: (target: UserSnapshot) => void = () => undefined,
) {
  const sub = req.path.userId;
  if (sub.toLowerCase() === req.auth.sub.toLowerCase()) {
    throw new ForbiddenError({ details: { reason: 'self_action' } });
  }
  const target = await loadUser(sub);
  assertMayAct(req, target);
  if (target.metadata.status === 'deleting') throw conflict('deleting');
  check(target);
  await effect(target, new Date().toISOString());
  invalidateSession(target.userId);
  invalidateStaff(target.userId);
  await audit(req, action, target.userId, req.body.reason);
  return ok((await loadUser(target.userId)).metadata, { correlationId: req.correlationId });
}

const userPool = (): string => requireEnv('USER_POOL_ID');

/** POST /v1/admin/users/search: exact email only. */
export const postSearch = route<undefined, undefined, { email: string }>(
  { staff: STAFF, schemas: { body: UserSearchRequestSchema }, rateLimit: SEARCH_LIMIT },
  async (req) => {
    const hmac = await emailHmac(req.body.email);
    const base = {
      action: AuditAction.SUPPORT_USER_SEARCHED,
      actorId: req.auth.sub,
      actorRoles: req.context.staffRoles ?? [],
      targetType: 'email' as const,
      targetId: hmac,
      correlationId: req.correlationId ?? 'unknown',
    };
    let found;
    try {
      found = await loadUser(req.body.email);
    } catch (error) {
      if (error instanceof NotFoundError) await writeAudit(base);
      throw error;
    }
    await writeAudit({ ...base, details: { foundUserId: found.userId } });
    return ok(found.metadata, { correlationId: req.correlationId });
  },
);

/** GET /v1/admin/users/{userId}. */
export const getUser = route<Params, undefined, undefined>(
  { staff: STAFF, schemas: { path: UserIdParamsSchema }, rateLimit: READ_LIMIT },
  async (req) => {
    const found = await loadUser(req.path.userId);
    await audit(req, AuditAction.SUPPORT_USER_VIEWED, found.userId);
    return ok(found.metadata, { correlationId: req.correlationId });
  },
);

const actionOptions = <TBody>(body: z.ZodType<TBody>) => ({
  staff: STAFF,
  schemas: { path: UserIdParamsSchema, body },
  rateLimit: WRITE_LIMIT,
});

/** POST /v1/admin/users/{userId}/disable. */
export const postDisable = route<Params, undefined, ReasonOnly>(
  actionOptions(ReasonOnlySchema),
  (req) =>
    runAction(
      req,
      AuditAction.SUPPORT_ACCOUNT_DISABLED,
      async (target) => {
        await cognitoClient.send(
          new AdminDisableUserCommand({ UserPoolId: userPool(), Username: target.userId }),
        );
        await updateProfile(target.userId, '#status = :disabled, tokensValidAfter = :now', {
          ':disabled': 'disabled',
        });
      },
      (target) => {
        if (target.metadata.status === 'disabled') throw conflict('already_disabled');
      },
    ),
);

/** POST /v1/admin/users/{userId}/enable. */
export const postEnable = route<Params, undefined, ReasonOnly>(
  actionOptions(ReasonOnlySchema),
  (req) =>
    runAction(
      req,
      AuditAction.SUPPORT_ACCOUNT_ENABLED,
      async (target) => {
        await cognitoClient.send(
          new AdminEnableUserCommand({ UserPoolId: userPool(), Username: target.userId }),
        );
        await updateProfile(target.userId, '#status = :active', { ':active': 'active' });
      },
      (target) => {
        if (target.metadata.status === 'active') throw conflict('already_enabled');
      },
    ),
);

/** POST /v1/admin/users/{userId}/resend-verification: only for unconfirmed accounts. */
export const postResendVerification = route<Params, undefined, ReasonOnly>(
  actionOptions(ReasonOnlySchema),
  (req) =>
    runAction(
      req,
      AuditAction.SUPPORT_VERIFICATION_RESENT,
      async (target) => {
        await resendConfirmationCode(requireEnv('WEB_CLIENT_ID'), target.email);
      },
      (target) => {
        if (target.metadata.verification === 'confirmed') throw conflict('already_verified');
      },
    ),
);

/** POST /v1/admin/users/{userId}/quota-reset: upsert of the current month's item in the owner's time zone (F-08, CL-28). */
export const postQuotaReset = route<Params, undefined, ReasonOnly>(
  actionOptions(ReasonOnlySchema),
  (req) =>
    runAction(req, AuditAction.SUPPORT_QUOTA_RESET, async (target, nowIso) => {
      const at = new Date(nowIso);
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.aiQuotaUsage(target.userId, quotaMonthOf(target.timeZone, at)),
          UpdateExpression:
            'SET #et = :t, importsCounted = :zero, resetBy = :staff, resetAt = :now, #ttl = if_not_exists(#ttl, :ttl)',
          ExpressionAttributeNames: { '#et': ATTR.ENTITY_TYPE, '#ttl': ATTR.TTL },
          ExpressionAttributeValues: {
            ':t': 'AiQuotaUsage',
            ':zero': 0,
            ':staff': req.auth.sub,
            ':now': nowIso,
            ':ttl': ttlFrom(at, TTL_SECONDS.aiQuota),
          },
        }),
      );
    }),
);

/** POST /v1/admin/users/{userId}/suppression-clear: SES v2 removal (not found is fine) + PROFILE flag. */
export const postSuppressionClear = route<Params, undefined, ReasonOnly>(
  actionOptions(ReasonOnlySchema),
  (req) =>
    runAction(req, AuditAction.SUPPORT_SUPPRESSION_CLEARED, async (target) => {
      try {
        await ses().send(new DeleteSuppressedDestinationCommand({ EmailAddress: target.email }));
      } catch (error) {
        if (!(error instanceof Error && error.name === 'NotFoundException')) throw error;
      }
      await updateProfile(target.userId, 'emailDeliveryStatus = :d', { ':d': 'delivering' });
    }),
);

/** POST /v1/admin/users/{userId}/mfa-reset: TOTP disabled, marker for the next sign-in, email to the user. */
export const postMfaReset = route<Params, undefined, { reason: string }>(
  actionOptions(MfaResetRequestSchema),
  (req) =>
    runAction(
      req,
      AuditAction.SUPPORT_MFA_RESET,
      async (target, now) => {
        await cognitoClient.send(
          new AdminSetUserMFAPreferenceCommand({
            UserPoolId: userPool(),
            Username: target.userId,
            SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
          }),
        );
        await updateProfile(target.userId, 'mfaEnabled = :off, mfaResetAt = :reset', {
          ':off': false,
          ':reset': now,
        });
        await getMailer().send({
          to: target.email,
          template: 'mfaResetBySupport',
          lang: target.language,
        });
      },
      (target) => {
        if (!target.metadata.mfaEnabled) throw conflict('mfa_not_enabled');
      },
    ),
);

/** POST /v1/admin/users/{userId}/deletion: the standard deletion (CL-10) without re-authentication. */
export const postDeletion = route<Params, undefined, { reason: string }>(
  actionOptions(AdminDeletionRequestSchema),
  async (req) => {
    const sub = req.path.userId;
    if (sub.toLowerCase() === req.auth.sub.toLowerCase()) {
      throw new ForbiddenError({ details: { reason: 'self_action' } });
    }
    const target = await loadUser(sub);
    assertMayAct(req, target);
    if (target.metadata.status === 'deleting') throw conflict('deleting');
    const result = await startAccountDeletion(target.userId, {
      trigger: 'support',
      actorId: req.auth.sub,
      reason: req.body.reason,
      email: target.email,
      lang: target.language,
      ...(req.correlationId !== undefined && { correlationId: req.correlationId }),
    });
    if (!result.started) throw conflict('deleting');
    invalidateSession(target.userId);
    invalidateStaff(target.userId);
    await audit(req, AuditAction.SUPPORT_ACCOUNT_DELETION, target.userId, req.body.reason);
    return json(
      202,
      { status: DELETION_REQUESTED_STATUS, requestedAt: result.requestedAt },
      { correlationId: req.correlationId },
    );
  },
);
