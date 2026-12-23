// Cognito post-authentication trigger [FR-007] [FR-008] [NFR-014].
// Runs after a successful sign-in. Every step is best effort: a failure is logged (error name only) and never
// blocks a valid sign-in. Steps: delete the known-user lockout (`USER#<sub>/LOCKOUT`), update the activity item
// (`USER#<sub>/ACTIVITY`, data-model.md 2.5), write the `auth.signin.success` audit entry.
// No email, token, code or IP address is logged or written.
import { getParameter } from '@aws-lambda-powertools/parameters/ssm';
import { DeleteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { PostAuthenticationTriggerEvent, Context } from 'aws-lambda';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { ATTR, gsi2, keys } from '@truffe-pet-health/shared/model/keys';
import { writeAudit } from '../../platform/audit.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { logger } from '../../platform/logger.ts';

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : 'UnknownError';

/** Deletes the known-user lockout counter after a successful sign-in [FR-008]. */
const clearLockout = async (sub: string): Promise<void> => {
  const key = keys.signInLockout(sub);
  await getDocClient().send(
    new DeleteCommand({ TableName: mainTableName(), Key: { PK: key.PK, SK: key.SK } }),
  );
};

/**
 * Records the last sign-in, moves the activity item to its month bucket and clears the inactivity markers
 * (data-model.md 2.5, CL-13) [FR-007] [FR-215]. The condition skips an account being deleted (ACTIVITY without
 * `GSI2PK`, F-04): sign-in never fails (returns `false`). Audits `account.inactivity.cancelled` when a pending purge was cancelled.
 */
const touchActivity = async (sub: string, now: Date, correlationId: string): Promise<boolean> => {
  const key = keys.userActivity(sub);
  const lastSignInAt = now.toISOString();
  const index = gsi2.inactive(lastSignInAt.slice(0, 7), sub);
  let result;
  try {
    result = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: key.PK, SK: key.SK },
        UpdateExpression:
          'SET #et = :et, lastSignInAt = :now, #gsi2pk = :gsi2pk, #gsi2sk = :gsi2sk, #updatedAt = :now REMOVE inactivityWarnedAt, purgeDueOn, noticeAttempts',
        ConditionExpression: 'attribute_not_exists(PK) OR attribute_exists(#gsi2pk)',
        ExpressionAttributeNames: {
          '#et': ATTR.ENTITY_TYPE,
          '#gsi2pk': ATTR.GSI2PK,
          '#gsi2sk': ATTR.GSI2SK,
          '#updatedAt': ATTR.UPDATED_AT,
        },
        ExpressionAttributeValues: {
          ':et': 'UserActivity',
          ':now': lastSignInAt,
          ':gsi2pk': index.GSI2PK,
          ':gsi2sk': index.GSI2SK,
        },
        ReturnValues: 'UPDATED_OLD',
      }),
    );
  } catch (error) {
    if (errorName(error) === 'ConditionalCheckFailedException') {
      logger.info('post-auth activity skipped (account deleting)');
      return false;
    }
    throw error;
  }
  if (result.Attributes?.purgeDueOn !== undefined) {
    await writeAudit(
      {
        action: AuditAction.INACTIVITY_CANCELLED,
        actorId: sub,
        targetType: 'user',
        targetId: sub,
        correlationId,
      },
      { bestEffort: true },
    );
  }
  return true;
};

/** Writes the `auth.signin.success` audit entry (best effort) [NFR-014]. */
const auditSignIn = async (sub: string, correlationId: string): Promise<void> => {
  await writeAudit(
    {
      action: AuditAction.SIGNIN_SUCCESS,
      actorId: sub,
      targetType: 'user',
      targetId: sub,
      correlationId,
    },
    { bestEffort: true },
  );
};

/** Runs one best-effort step; a failure is logged with the step name and error name only. */
const bestEffort = async (step: string, run: () => Promise<void>): Promise<void> => {
  try {
    await run();
  } catch (error) {
    logger.error('post-auth step failed (best effort)', { step, errorName: errorName(error) });
  }
};

/** Server client id (SSM, cached). Unknown means "treat as a user sign-in" (the audit stays, never lost). */
/** Upper bound of the SSM lookup, far below the 5 s Cognito trigger timeout (n4). */
export const SSM_LOOKUP_TIMEOUT_MS = 800;

class LookupTimeoutError extends Error {
  override name = 'LookupTimeoutError';
}

const loadServerClientId = async (): Promise<string | undefined> => {
  const name = process.env.SERVER_CLIENT_ID_PARAM;
  if (!name) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new LookupTimeoutError('SSM lookup timed out')),
      SSM_LOOKUP_TIMEOUT_MS,
    );
  });
  try {
    const value = await Promise.race([getParameter(name, { maxAge: 300 }), timeout]);
    return value === undefined || value === '' ? undefined : value;
  } finally {
    clearTimeout(timer);
  }
};

const isServerReauth = async (event: PostAuthenticationTriggerEvent): Promise<boolean> => {
  try {
    const id = await loadServerClientId();
    return id !== undefined && event.callerContext?.clientId === id;
  } catch (error) {
    logger.warn('post-auth server client lookup failed', { errorName: errorName(error) });
    return false;
  }
};

export const handler = async (
  event: PostAuthenticationTriggerEvent,
  context: Context,
): Promise<PostAuthenticationTriggerEvent> => {
  const sub = event.request?.userAttributes?.sub;
  if (!sub) {
    logger.warn('post-auth without sub (skipped)');
    return event;
  }
  const correlationId = context?.awsRequestId || 'post-auth';
  const now = new Date();

  await bestEffort('clear-lockout', () => clearLockout(sub));
  // m3: a server re-authentication (password change, MFA setup/enable/disable) is not a user sign-in: no activity
  // bump, no `auth.signin.success` audit entry.
  if (await isServerReauth(event)) return event;
  let deleting = false;
  await bestEffort('touch-activity', async () => {
    deleting = !(await touchActivity(sub, now, correlationId));
  });
  // A deleting account (F-04): nothing is written or audited, the sign-in is still allowed.
  if (!deleting) await bestEffort('audit', () => auditSignIn(sub, correlationId));

  return event;
};
