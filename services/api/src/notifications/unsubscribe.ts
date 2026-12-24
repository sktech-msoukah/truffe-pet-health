// Public one-click unsubscribe (CL-20) [US-037] [FR-103] [NFR-009] [NFR-011] [NFR-014]:
// `POST /v1/email/unsubscribe?t=<token>` (RFC 8058). GET is not routed. The token is verified with
// `verifyUnsubscribeToken` (never throws). Effect: `notify.emailReminders = false` on the PROFILE, audit
// `account.preferences.changed` (reason `unsubscribe`). An already-unsubscribed, unknown or deleted account gives the
// same 200 (no oracle); a bad signature or format gives 400 `invalid_token`. Token and address are never logged.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_NOTIFY_PREFERENCES,
  type NotifyPreferences,
} from '@truffe-pet-health/shared/api/account';
import {
  UNSUBSCRIBED_STATUS,
  UnsubscribeBodySchema,
  UnsubscribeQuerySchema,
  type UnsubscribeQuery,
} from '@truffe-pet-health/shared/api/notifications';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { ATTR, keys } from '@truffe-pet-health/shared/model/keys';
import { REMINDER_LIMITS, REMINDER_RATE_SCOPES } from '@truffe-pet-health/shared/reminders/limits';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { type HttpResponse, ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import {
  type HttpRequest,
  type RouteOptions,
  route,
  validationFailed,
} from '../platform/middleware/index.ts';
import { rateLimitSubjectHash } from '../platform/rate-limit-deps.ts';
import { verifyUnsubscribeToken } from './unsubscribe-token.ts';

export const unsubscribeRouteOptions: RouteOptions<undefined, UnsubscribeQuery, undefined, true> = {
  public: true,
  schemas: { query: UnsubscribeQuerySchema },
  rateLimit: [
    {
      scope: REMINDER_RATE_SCOPES.unsubscribePerIp,
      key: 'ip',
      ...REMINDER_LIMITS.unsubscribePerIp,
    },
  ],
};

type UnsubscribeRequest = HttpRequest<undefined, UnsubscribeQuery, undefined, true>;

/** Accepts an empty body, JSON `{}` or the RFC 8058 form `List-Unsubscribe=One-Click`; anything else is a 400. */
export const checkUnsubscribeBody = (event: {
  body?: string | undefined;
  isBase64Encoded?: boolean | undefined;
}): void => {
  if (event.body === undefined || event.body === '') return;
  const text = (
    event.isBase64Encoded === true ? Buffer.from(event.body, 'base64').toString('utf8') : event.body
  ).trim();
  if (text === '') return;
  let candidate: unknown;
  if (text.startsWith('{')) {
    try {
      candidate = JSON.parse(text) as unknown;
    } catch {
      throw validationFailed([{ path: ['body'], code: 'invalid_json' }]);
    }
  } else {
    candidate = Object.fromEntries(new URLSearchParams(text));
  }
  if (!UnsubscribeBodySchema.safeParse(candidate).success) {
    throw validationFailed([{ path: ['body'], code: 'invalid_body' }]);
  }
};

const isConditionFailure = (error: unknown): boolean =>
  error instanceof Error && error.name === 'ConditionalCheckFailedException';

/**
 * Sets `notify.emailReminders = false`. Returns true when something changed. First attempt: `notify` exists and
 * the flag is not already false. Second: `notify` is absent, so it is created from the CL-06 defaults. A condition
 * failure of both means unknown, deleted or already unsubscribed: nothing to do.
 */
export async function disableEmailReminders(sub: string, now: string): Promise<boolean> {
  const client = getDocClient();
  const key = keys.userProfile(sub);
  try {
    await client.send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: key,
        UpdateExpression: 'SET #notify.#er = :off, #u = :now ADD #v :one',
        ConditionExpression:
          'attribute_exists(PK) AND attribute_exists(#notify) AND #notify.#er <> :off',
        ExpressionAttributeNames: {
          '#notify': 'notify',
          '#er': 'emailReminders',
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
        },
        ExpressionAttributeValues: { ':off': false, ':now': now, ':one': 1 },
      }),
    );
    return true;
  } catch (error) {
    if (!isConditionFailure(error)) throw error;
  }
  const defaults: NotifyPreferences = { ...DEFAULT_NOTIFY_PREFERENCES, emailReminders: false };
  try {
    await client.send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: key,
        UpdateExpression: 'SET #notify = :notify, #u = :now ADD #v :one',
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(#notify)',
        ExpressionAttributeNames: {
          '#notify': 'notify',
          '#u': ATTR.UPDATED_AT,
          '#v': ATTR.VERSION,
        },
        ExpressionAttributeValues: { ':notify': defaults, ':now': now, ':one': 1 },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionFailure(error)) return false;
    throw error;
  }
}

/** `POST /v1/email/unsubscribe`. */
export const unsubscribeHandler = async (request: UnsubscribeRequest): Promise<HttpResponse> => {
  checkUnsubscribeBody(request.event);
  const claims = await verifyUnsubscribeToken(request.query.t);
  if (claims === undefined) {
    throw validationFailed([{ path: ['query', 't'], code: 'invalid_token' }]);
  }
  const changed = await disableEmailReminders(claims.sub, new Date().toISOString());
  if (changed) {
    const sourceIp = (request.event.requestContext as { http?: { sourceIp?: string } }).http
      ?.sourceIp;
    let sourceIpHash: string | undefined;
    try {
      sourceIpHash =
        sourceIp === undefined ? undefined : await rateLimitSubjectHash('ip', sourceIp);
    } catch {
      sourceIpHash = undefined;
    }
    await writeAudit(
      {
        action: AuditAction.PREFERENCES_CHANGED,
        actorId: claims.sub,
        targetType: 'user',
        targetId: claims.sub,
        correlationId: request.correlationId ?? '',
        reason: 'unsubscribe',
        ...(sourceIpHash !== undefined && { sourceIpHash }),
      },
      { bestEffort: true },
    );
    logger.info('EmailRemindersUnsubscribed');
  }
  return ok({ status: UNSUBSCRIBED_STATUS }, { correlationId: request.correlationId });
};

/** Middleware-wrapped route handler, wired by the `api-reminders` router (T027). */
export const unsubscribe = route(unsubscribeRouteOptions, unsubscribeHandler);
