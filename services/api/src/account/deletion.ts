// startAccountDeletion (CL-10 steps 1-7, FR-024, FR-025, FR-195, FR-215): shared by `POST /v1/me/deletion`,
// the support deletion action and the inactivity job. Everything after the transaction is best effort or
// retried by the reconciler (a `PURGEPENDING` evidence without a running execution is restarted, CL-13 c).
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import { QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { ATTR, SK_PREFIX, keys, type Lang } from '@truffe-pet-health/shared/model/keys';
import { ulid } from 'ulid';
import { adminUserGlobalSignOut } from '../identity/cognito.ts';
import { getMailer, type Mailer } from '../identity/mail/mailer.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { NotFoundError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { invalidateSession } from '../platform/middleware/session-guard.ts';
import { buildEvidenceItem, deletionPseudoId, type DeletionTrigger } from './evidence.ts';
import { cancelUserNotifications } from './registry.ts';
import { startPurgeExecution, type StartPurge } from './sfn.ts';

/** The purge starts this many days after the request in the confirmation email (SLA 30 days, FR-024). */
export const DELETION_NOTICE_DAYS = 30;

export interface StartDeletionOptions {
  trigger: DeletionTrigger;
  /** `sub` of the user, the staff member, or `anon` for the inactivity job. */
  actorId: string;
  /** Support reason (3-500 characters), audited. */
  reason?: string;
  /** Address read from Cognito before the call; never logged or stored. */
  email: string;
  lang: Lang;
  /** Required for `inactivity`: the `ACTIVITY.GSI2PK` the job saw (`PURGEDUE#<date>`); a mismatch cancels. */
  purgeDueKey?: string;
  correlationId?: string;
}

export type StartDeletionResult =
  | { started: true; deletionId: string; requestedAt: string }
  | { started: false; reason: 'already_deleting' | 'inactivity_cancelled' };

export interface StartDeletionDeps {
  now?: () => Date;
  newId?: (at: Date) => string;
  startPurge?: StartPurge;
  mailer?: Pick<Mailer, 'send'>;
  userPoolId?: () => string;
}

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : 'UnknownError';

const formatDate = (at: Date, lang: Lang): string =>
  new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: 'UTC' }).format(at);

/** Step 2: pending exports become `cancelled` (conditional, a worker finishing first wins). */
async function cancelPendingExports(sub: string, nowIso: string): Promise<void> {
  const client = getDocClient();
  const TableName = mainTableName();
  let startKey: Record<string, unknown> | undefined;
  do {
    const page = await client.send(
      new QueryCommand({
        TableName,
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :p)',
        FilterExpression: '#status = :pending',
        ExpressionAttributeNames: { '#pk': ATTR.PK, '#sk': ATTR.SK, '#status': 'status' },
        ExpressionAttributeValues: {
          ':pk': keys.userProfile(sub).PK,
          ':p': SK_PREFIX.dataExport,
          ':pending': 'pending',
        },
        ProjectionExpression: '#pk, #sk',
        ExclusiveStartKey: startKey,
      }),
    );
    for (const item of page.Items ?? []) {
      try {
        await client.send(
          new UpdateCommand({
            TableName,
            Key: { PK: item[ATTR.PK] as string, SK: item[ATTR.SK] as string },
            UpdateExpression: 'SET #status = :cancelled, #u = :now ADD #v :one REMOVE #g1, #g2',
            ConditionExpression: '#status = :pending',
            ExpressionAttributeNames: {
              '#status': 'status',
              '#u': ATTR.UPDATED_AT,
              '#v': ATTR.VERSION,
              '#g1': ATTR.GSI2PK,
              '#g2': ATTR.GSI2SK,
            },
            ExpressionAttributeValues: {
              ':cancelled': 'cancelled',
              ':pending': 'pending',
              ':now': nowIso,
              ':one': 1,
            },
          }),
        );
      } catch (error) {
        if (errorName(error) !== 'ConditionalCheckFailedException') throw error;
      }
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey !== undefined);
}

const step = async (name: string, run: () => Promise<unknown>): Promise<void> => {
  try {
    await run();
  } catch (error) {
    // The purge's `identity` unit and the reconciler cover these; the deletion itself is committed.
    logger.error('deletion step failed', { step: name, errorName: errorName(error) });
  }
};

export async function startAccountDeletion(
  sub: string,
  options: StartDeletionOptions,
  deps: StartDeletionDeps = {},
): Promise<StartDeletionResult> {
  if (options.trigger === 'inactivity' && !options.purgeDueKey) {
    throw new Error('purgeDueKey is required for the inactivity trigger');
  }
  const at = (deps.now ?? (() => new Date()))();
  const now = at.toISOString();
  const deletionId = (deps.newId ?? ((d: Date) => ulid(d.getTime())))(at);
  const hmac = await deletionPseudoId(sub);
  const evidence = await buildEvidenceItem({
    sub,
    trigger: options.trigger,
    deletionId,
    requestedAt: at,
    hmac,
  });
  const TableName = mainTableName();
  const activity = keys.userActivity(sub);

  // Step 1: one transaction.
  const profileKey = keys.userProfile(sub);
  const inactivityGuard = options.trigger === 'inactivity';
  try {
    await getDocClient().send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName,
              Key: profileKey,
              UpdateExpression:
                'SET #status = :deleting, tokensValidAfter = :now, deletionRequestedAt = :now, #u = :now ADD #v :one REMOVE #g1, #g2',
              ConditionExpression: '#status <> :deleting',
              ExpressionAttributeNames: {
                '#status': 'status',
                '#u': ATTR.UPDATED_AT,
                '#v': ATTR.VERSION,
                '#g1': ATTR.GSI2PK,
                '#g2': ATTR.GSI2SK,
              },
              ExpressionAttributeValues: { ':deleting': 'deleting', ':now': now, ':one': 1 },
              ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
            },
          },
          {
            // No existence condition for user/support (data-model review F-06): an account without ACTIVITY
            // is still deleted; `if_not_exists(entityType)` keeps a created key-only item typed.
            Update: {
              TableName,
              Key: activity,
              UpdateExpression: 'SET #et = if_not_exists(#et, :t) REMOVE #g1, #g2',
              ...(inactivityGuard && { ConditionExpression: '#g1 = :purgeDueKey' }),
              ExpressionAttributeNames: {
                '#et': ATTR.ENTITY_TYPE,
                '#g1': ATTR.GSI2PK,
                '#g2': ATTR.GSI2SK,
              },
              ExpressionAttributeValues: {
                ':t': 'UserActivity',
                ...(inactivityGuard && { ':purgeDueKey': options.purgeDueKey }),
              },
            },
          },
          {
            Put: {
              TableName,
              Item: evidence,
              ConditionExpression: 'attribute_not_exists(PK)',
            },
          },
        ],
      }),
    );
  } catch (error) {
    if (error instanceof TransactionCanceledException) {
      const [profile, act, ev] = error.CancellationReasons ?? [];
      if (profile?.Code === 'ConditionalCheckFailed') {
        if (profile.Item === undefined) throw new NotFoundError();
        return { started: false, reason: 'already_deleting' };
      }
      if (act?.Code === 'ConditionalCheckFailed') {
        return { started: false, reason: 'inactivity_cancelled' };
      }
      if (ev?.Code === 'ConditionalCheckFailed')
        return { started: false, reason: 'already_deleting' };
    }
    throw error;
  }
  const correlationId = options.correlationId ?? deletionId;

  // Steps 2-4: best effort, the purge repeats the sign-out and removes everything else.
  await step('cancel-exports', () => cancelPendingExports(sub, now));
  await step('cancel-notifications', () => cancelUserNotifications(sub));
  await step('global-sign-out', () =>
    adminUserGlobalSignOut((deps.userPoolId ?? userPoolId)(), sub),
  );

  // Step 5: start the purge (name = deletion id, one retry); the reconciler restarts a missing execution.
  const startPurge = deps.startPurge ?? startPurgeExecution;
  const execution = {
    name: deletionId,
    input: { sub, deletionId, trigger: options.trigger, requestedAt: now },
  };
  try {
    await startPurge(execution);
  } catch {
    await step('start-execution', () => startPurge(execution));
  }

  // Step 6: transactional confirmation to the address read before the transaction.
  const deletionDate = new Date(at.getTime() + DELETION_NOTICE_DAYS * 86_400_000);
  await step('confirmation-email', () =>
    (deps.mailer ?? getMailer()).send({
      to: options.email,
      template: 'deletionConfirmation',
      lang: options.lang,
      params: { date: formatDate(deletionDate, options.lang) },
    }),
  );

  // Step 7: audit and local cache invalidation.
  invalidateSession(sub);
  await writeAudit(
    {
      action: AuditAction.DELETION_REQUESTED,
      actorId: options.actorId,
      targetType: 'user',
      targetId: sub,
      correlationId,
      ...(options.reason !== undefined && { reason: options.reason }),
    },
    { bestEffort: true },
  );
  return { started: true, deletionId, requestedAt: now };
}
