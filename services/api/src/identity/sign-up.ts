// Public sign-up [US-001] [US-002] [FR-001] [FR-002] [FR-003] [FR-004] [FR-005] [FR-006] [NFR-011]
// (CL-01, CL-03, CL-04). `POST /v1/auth/sign-up`: consents are recorded in a pending item BEFORE Cognito `SignUp`
// (the nonce in `ClientMetadata` is the proof for the pre-sign-up trigger). Every accepted path answers the same
// 202 body, no earlier than the latency floor (CL-04), so an existing account cannot be told from a new one.
import { randomBytes } from 'node:crypto';
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import {
  SIGN_UP_PENDING_STATUS,
  SignUpRequestSchema,
  type SignUpReplayEvent,
  type SignUpRequest,
} from '@truffe-pet-health/shared/api/auth';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  IDENTITY_LIMITS,
  NEUTRAL_RESPONSE_FLOOR_MS,
} from '@truffe-pet-health/shared/identity/limits';
import { ATTR, keys, TTL_SECONDS, type Lang } from '@truffe-pet-health/shared/model/keys';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  EmailDeliveryUnavailableError,
  RateLimitedError,
  ValidationError,
} from '../platform/errors.ts';
import { json, type HttpResponse } from '../platform/http.ts';
import { incrementMetric } from '../metrics/direct.ts';
import { logger, metrics } from '../platform/logger.ts';
import type { HttpRequest, RouteOptions } from '../platform/middleware/index.ts';
import { rateLimitSubjectHash } from '../platform/rate-limit-deps.ts';
import { emailHmac, normaliseEmail } from '../platform/secrets.ts';
import { cognitoClient, signUp, UsernameExistsError } from './cognito.ts';
import { assertEmailCapNotSet, setEmailCap } from './email-cap.ts';
import { getCurrentLegalVersions } from './legal-versions.ts';
import { getMailer } from './mail/mailer.ts';
import { deletePendingSignUp } from './profile.ts';

const AGE_DECLARATION_SEQ = 1;
const lambdaClient = new LambdaClient({});
/** Max wait for the informational "already registered" email (CL-04 floor is 1,500 ms; the cap keeps the confirmed-existing path's work time
 * well below it, max SignUpWorkMs per path <= 1,350 ms). */
const INFORMATIONAL_SEND_CAP_MS = 600;

export const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`Missing environment variable ${name}`);
  return value;
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export type SignUpPath = 'new' | 'existing_confirmed' | 'existing_unconfirmed' | 'error';

/** CL-04: work time just before the floor wait, logged and emitted per path (never the email, never in the response). */
const recordWork = (startedAt: number, path: SignUpPath): void => {
  const workMs = Date.now() - startedAt;
  logger.info('Sign-up work time', { workMs, path });
  metrics.addDimension('path', path);
  metrics.addMetric('SignUpWorkMs', 'Milliseconds', workMs);
  metrics.publishStoredMetrics();
};

/** Holds the response until `floorMs` after `startedAt` (CL-04). */
export const waitForFloor = async (
  startedAt: number,
  floorMs: number = NEUTRAL_RESPONSE_FLOOR_MS,
): Promise<void> => {
  const remaining = floorMs - (Date.now() - startedAt);
  if (remaining > 0) await sleep(remaining);
};

export const isCognitoError = (err: unknown, name: string): boolean => {
  const own = (err as { name?: unknown } | null)?.name;
  const cause = (err as { cause?: { name?: unknown } } | null)?.cause?.name;
  return own === name || cause === name;
};

/** Cognito email cap (`LimitExceededException`, Lite plan) becomes 503; other rate errors stay 429. */
export const mapEmailCap = (err: unknown): unknown =>
  err instanceof RateLimitedError && isCognitoError(err, 'LimitExceededException')
    ? new EmailDeliveryUnavailableError({ cause: err })
    : err;

/**
 * Cognito password-policy rejections (the shared schema should prevent them, M2) become 400 `password_rule`.
 * Applied before the latency floor wait, so the answer is as slow as an accepted sign-up (no enumeration).
 */
export const mapSignUpError = (err: unknown): unknown =>
  isCognitoError(err, 'InvalidPasswordException') ||
  isCognitoError(err, 'InvalidParameterException')
    ? new ValidationError({
        details: { issues: [{ path: ['password'], code: 'password_rule' }] },
        cause: err,
      })
    : err;

export const acceptedResponse = (body: unknown, correlationId?: string): HttpResponse =>
  json(202, body, correlationId === undefined ? {} : { correlationId });

const correlationOf = (request: {
  correlationId: string | undefined;
  context: { awsRequestId: string };
}): string => request.correlationId ?? request.context.awsRequestId;

const sourceIp = (request: HttpRequest<undefined, undefined, unknown, true>): string | undefined =>
  (request.event.requestContext as { http?: { sourceIp?: string } }).http?.sourceIp;

export const signUpRouteOptions: RouteOptions<undefined, undefined, SignUpRequest, true> = {
  public: true,
  schemas: { body: SignUpRequestSchema },
  rateLimit: [
    { scope: 'signup-ip', key: 'ip', ...IDENTITY_LIMITS.signUpPerIp, failOpen: false },
    { scope: 'signup-email', key: 'email', ...IDENTITY_LIMITS.signUpPerEmail, failOpen: false },
  ],
};

type SignUpHttpRequest = HttpRequest<undefined, undefined, SignUpRequest, true>;

const signUpOnce = async (
  clientId: string,
  email: string,
  body: SignUpRequest,
  nonce: string,
): Promise<void> => {
  await signUp({
    clientId,
    email,
    password: body.password,
    language: body.locale,
    clientMetadata: { nonce },
  });
};

/**
 * D19: hands the UNCONFIRMED delete + replayed SignUp to the worker (async `Event` invoke, ~30 ms). A failure is logged and
 * swallowed: the answer stays the neutral 202 so the path is not distinguishable (the user can sign up again).
 */
const enqueueReplay = async (email: string, body: SignUpRequest, nonce: string): Promise<void> => {
  const payload: SignUpReplayEvent = {
    email,
    password: body.password,
    locale: body.locale,
    ...(body.timeZone === undefined ? {} : { timeZone: body.timeZone }),
    nonce,
  };
  try {
    await lambdaClient.send(
      new InvokeCommand({
        FunctionName: requireEnv('SIGNUP_REPLAY_FUNCTION_NAME'),
        InvocationType: 'Event',
        Payload: Buffer.from(JSON.stringify(payload)),
      }),
    );
  } catch (err) {
    logger.error('SIGNUP_REPLAY_ENQUEUE_FAILED', {
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
};

interface ExistingUser {
  confirmed: boolean;
  language: Lang;
}

const readExistingUser = async (email: string, fallback: Lang): Promise<ExistingUser> => {
  const out = await cognitoClient.send(
    new AdminGetUserCommand({ UserPoolId: requireEnv('USER_POOL_ID'), Username: email }),
  );
  const locale = out.UserAttributes?.find((a) => a.Name === 'locale')?.Value;
  return {
    confirmed: out.UserStatus !== 'UNCONFIRMED',
    language: locale === 'fr' || locale === 'en' ? locale : fallback,
  };
};

/** `POST /v1/auth/sign-up`. */
export const signUpHandler = async (request: SignUpHttpRequest): Promise<HttpResponse> => {
  const startedAt = Date.now();
  // F-3: the global email-cap flag is checked before any per-email branching.
  try {
    await assertEmailCapNotSet();
  } catch (err) {
    recordWork(startedAt, 'error');
    await waitForFloor(startedAt);
    throw err;
  }
  const body = request.body;
  const email = normaliseEmail(body.email);
  const correlationId = correlationOf(request);
  const clientId = requireEnv('WEB_CLIENT_ID');
  const hmac = await emailHmac(email);
  const ip = sourceIp(request);
  const sourceIpHash = ip === undefined ? undefined : await rateLimitSubjectHash('ip', ip);

  const legal = await getCurrentLegalVersions(body.locale);
  const nonce = randomBytes(16).toString('base64url');
  const now = new Date();
  await getDocClient().send(
    new PutCommand({
      TableName: mainTableName(),
      Item: {
        ...keys.pendingSignUp(hmac),
        [ATTR.ENTITY_TYPE]: 'PendingSignUp',
        nonce,
        nonceIssuedAt: now.toISOString(),
        language: body.locale,
        ...(body.timeZone === undefined ? {} : { timeZone: body.timeZone }),
        consents: {
          terms: legal.terms,
          privacy: legal.privacy,
          age15: { seq: AGE_DECLARATION_SEQ },
        },
        acceptedAt: now.toISOString(),
        ...(sourceIpHash === undefined ? {} : { sourceIpHash }),
        [ATTR.TTL]: Math.floor(now.getTime() / 1000) + TTL_SECONDS.pendingSignUp,
      },
    }),
  );

  let existing = false;
  let path: SignUpPath = 'new';
  try {
    try {
      await signUpOnce(clientId, email, body, nonce);
      await incrementMetric('signups');
    } catch (err) {
      if (!(err instanceof UsernameExistsError)) throw err;
      const user = await readExistingUser(email, body.locale);
      if (user.confirmed) {
        existing = true;
        path = 'existing_confirmed';
        await deletePendingSignUp(hmac, nonce);
        // m2: capped well under the floor so a slow SES call cannot make this path distinguishable by timing.
        const winner = await Promise.race([
          getMailer()
            .send({ to: email, template: 'signUpAttempt', lang: user.language })
            .then(() => 'sent' as const),
          sleep(INFORMATIONAL_SEND_CAP_MS).then(() => 'deferred' as const),
        ]);
        if (winner === 'deferred') {
          metrics.addMetric('SignUpAttemptEmailDeferred', 'Count', 1);
          metrics.publishStoredMetrics();
        }
      } else {
        path = 'existing_unconfirmed';
        await enqueueReplay(email, body, nonce);
      }
    }
  } catch (err) {
    if (!existing) {
      await deletePendingSignUp(hmac, nonce).catch(() => undefined);
    }
    const mapped = mapSignUpError(mapEmailCap(err));
    if (mapped instanceof EmailDeliveryUnavailableError) {
      await setEmailCap().catch((flagErr: unknown) => {
        logger.error('EMAIL_CAP_FLAG_WRITE_FAILED', {
          errorName: flagErr instanceof Error ? flagErr.name : 'unknown',
        });
      });
    }
    // Every error path honours the floor (CL-04) so a rejection cannot be timed apart from an accepted sign-up.
    recordWork(startedAt, 'error');
    await waitForFloor(startedAt);
    throw mapped;
  }

  await writeAudit(
    {
      action: existing ? AuditAction.SIGNUP_EXISTING : AuditAction.SIGNUP_REQUESTED,
      actorId: 'anon',
      targetType: 'email',
      targetId: hmac,
      ...(sourceIpHash === undefined ? {} : { sourceIpHash }),
      correlationId,
    },
    { bestEffort: true },
  );
  logger.info('Sign-up accepted');

  recordWork(startedAt, path);
  await waitForFloor(startedAt);
  return acceptedResponse({ status: SIGN_UP_PENDING_STATUS }, request.correlationId);
};
