// Cognito PreAuthentication trigger [FR-008] [US-003] [NFR-011] [NFR-014]. With the app client setting
// PreventUserExistenceErrors = ENABLED, Cognito also invokes it for unknown users (`userNotFound = true`);
// the response is then identical to a known user's (same flow, same error), so the lockout reveals nothing.
// Known user: lockout item keyed by `sub`. Unknown user: keyed by the email HMAC (TTL 24 h, never reset).
// Deny = throw `TOO_MANY_ATTEMPTS`; Cognito surfaces it as a generic error to the client.
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Logger } from '@aws-lambda-powertools/logger';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { keys, type PrimaryKey } from '@truffe-pet-health/shared/model/keys';
import type {
  Context,
  PreAuthenticationTriggerEvent,
  PreAuthenticationTriggerHandler,
} from 'aws-lambda';
import { writeAudit, type AuditInput } from '../../platform/audit.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { logger as defaultLogger, metrics as defaultMetrics } from '../../platform/logger.ts';
import { emailHmac } from '../../platform/secrets.ts';
import { registerAttempt } from './lockout.ts';

/** Error message returned to Cognito when the account is locked (FR-008). */
export const TOO_MANY_ATTEMPTS = 'TOO_MANY_ATTEMPTS';
/** Production metric (EMF) counting denied attempts. */
export const SIGNIN_LOCKED_METRIC = 'SignInLocked';

export interface PreAuthDeps {
  client?: DynamoDBDocumentClient;
  tableName?: string;
  now?: () => Date;
  hmac?: (email: string) => Promise<string>;
  audit?: typeof writeAudit;
  logger?: Pick<Logger, 'warn'>;
  metrics?: Pick<Metrics, 'addMetric' | 'publishStoredMetrics'>;
  env?: string;
}

interface Subject {
  key: PrimaryKey;
  audit: Pick<AuditInput, 'actorId' | 'targetType' | 'targetId'>;
}

const resolveSubject = async (
  event: PreAuthenticationTriggerEvent,
  hmac: (email: string) => Promise<string>,
): Promise<Subject> => {
  const sub = event.request.userAttributes?.sub;
  if (!event.request.userNotFound && sub) {
    return {
      key: keys.signInLockout(sub),
      audit: { actorId: sub, targetType: 'user', targetId: sub },
    };
  }
  // Unknown user: the typed username is the (normalised) email address the account would have.
  const hash = await hmac(event.request.userAttributes?.email ?? event.userName);
  return {
    key: keys.unknownSignInLockout(hash),
    audit: { actorId: `unknown:${hash}`, targetType: 'email', targetId: hash },
  };
};

export const createHandler = (deps: PreAuthDeps = {}): PreAuthenticationTriggerHandler => {
  return async (event: PreAuthenticationTriggerEvent, context?: Context) => {
    const correlationId = context?.awsRequestId ?? 'pre-auth';
    const now = deps.now ?? (() => new Date());
    const audit = deps.audit ?? writeAudit;
    const subject = await resolveSubject(event, deps.hmac ?? emailHmac);
    const result = await registerAttempt(subject.key, {
      client: deps.client ?? getDocClient(),
      tableName: deps.tableName ?? mainTableName(),
      now,
    });
    const action = result.allowed ? AuditAction.SIGNIN_ATTEMPT : AuditAction.SIGNIN_LOCKED;
    await audit(
      { action, ...subject.audit, correlationId },
      { bestEffort: true },
      {
        ...(deps.client && { client: deps.client }),
        now,
      },
    );
    if (!result.allowed) {
      (deps.logger ?? defaultLogger).warn('sign-in denied: too many attempts', { correlationId });
      if ((deps.env ?? process.env.APP_ENV) === 'prod') {
        const m = deps.metrics ?? defaultMetrics;
        m.addMetric(SIGNIN_LOCKED_METRIC, 'Count', 1);
        m.publishStoredMetrics();
      }
      throw new Error(TOO_MANY_ATTEMPTS);
    }
    return event;
  };
};

export const handler: PreAuthenticationTriggerHandler = createHandler();
