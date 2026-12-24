// POST /v1/me/email-change and /verify [US-009] [FR-018] [NFR-009] [NFR-011] [NFR-014] (CL-08, plan D3).
// Server-side: the web token has no admin scope, so every Cognito change is an Admin* call or a call on a server-client
// token obtained by `identity/reauth.ts` (revoked in a `finally`). Step 1 re-authenticates, asks Cognito to change the
// email attribute (the pool keeps the original address and mails a code to the new one through the custom-message
// trigger) and stores `USER#<sub>/EMAILCHANGE`. Step 2 re-authenticates again, confirms the code with
// `VerifyUserAttribute` and moves the PROFILE email lookup (GSI2). An address used by another account gets the same
// neutral 202 as success. No address (other than masked), password, code or token is logged or audited.
import { GetCommand, PutCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  EMAIL_CHANGED_STATUS,
  EMAIL_CHANGE_ACCEPTED_STATUS,
  EmailChangeRequestSchema,
  EmailChangeVerifyRequestSchema,
  type EmailChangeRequest,
  type EmailChangeVerifyRequest,
} from '@truffe-pet-health/shared/api/account';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  ATTR,
  gsi2,
  isExpired,
  keys,
  ttlFrom,
  TTL_SECONDS,
} from '@truffe-pet-health/shared/model/keys';
import {
  EmailAlreadyUsedError,
  EmailLimitExceededError,
  adminGetAccount,
  adminRequestEmailChange,
  verifyEmailAttribute,
} from '../identity/cognito.ts';
import { assertEmailCapNotSet, setEmailCap } from '../identity/email-cap.ts';
import { getMailer } from '../identity/mail/mailer.ts';
import { getProfile } from '../identity/profile.ts';
import {
  clearLockoutAfterReauth,
  reauthenticate,
  refreshTokenOf,
  revoke,
  type ReauthResult,
} from '../identity/reauth.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  EmailDeliveryUnavailableError,
  InvalidCredentialsError,
  InvalidVerificationCodeError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
  ValidationError,
} from '../platform/errors.ts';
import { json, ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { invalidateSession } from '../platform/middleware/session-guard.ts';
import { notifySecurityEvent } from '../notifications/security.ts';
import { emailHmac, normaliseEmail } from '../platform/secrets.ts';

export const EMAIL_CHANGE_RATE_LIMIT: RateLimitOptions = {
  scope: ACCOUNT_RATE_SCOPES.emailChange,
  key: 'sub',
  ...ACCOUNT_LIMITS.emailChange,
};
export const EMAIL_VERIFY_RATE_LIMIT: RateLimitOptions = {
  scope: ACCOUNT_RATE_SCOPES.emailVerify,
  key: 'sub',
  ...ACCOUNT_LIMITS.emailVerify,
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string'
    ? err.name
    : undefined;

/** `c***@example.com`: first character, `***@`, domain (data-model 2.3). */
export const maskEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  return `${Array.from(email.slice(0, at))[0] ?? ''}***${email.slice(at)}`;
};

interface PendingItem {
  newEmailHmac: string;
  newEmailMasked: string;
  requestedAt: string;
  expiresAt: number;
}

/** Non-expired `EMAILCHANGE` item (TTL deletion is lazy, so expiry is checked here). */
export const getPendingEmailChange = async (
  sub: string,
  now = new Date(),
): Promise<PendingItem | undefined> => {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.pendingEmailChange(sub),
      ConsistentRead: true,
    }),
  );
  const item = out.Item as PendingItem | undefined;
  if (item === undefined || isExpired(item.expiresAt, now)) return undefined;
  return item;
};

/** Password (and TOTP) proof on the server client. A TOTP challenge without a code is a client-visible 400 reason. */
const proveIdentity = async (
  sub: string,
  email: string,
  password: string,
  mfaCode: string | undefined,
  onRefreshToken: (token: string | undefined) => void,
): Promise<ReauthResult & { kind: 'tokens' }> => {
  const result = await reauthenticate({
    username: email,
    password,
    ...(mfaCode === undefined ? {} : { code: mfaCode }),
  });
  onRefreshToken(refreshTokenOf(result));
  if (result.kind === 'mfa') {
    await clearLockoutAfterReauth(sub, result);
    throw new InvalidCredentialsError({ details: { reason: 'mfa_code_required' } });
  }
  return result;
};

const formatDate = (at: Date, lang: string, timeZone: string): string => {
  try {
    return at.toLocaleDateString(lang, { timeZone, dateStyle: 'long' });
  } catch {
    return at.toISOString().slice(0, 10);
  }
};

/** Notice to the OLD address; best effort (the change is already done). */
const notifyOldAddress = async (
  sub: string,
  email: string,
  template: 'emailChangeRequested' | 'emailChanged',
): Promise<void> => {
  try {
    const profile = await getProfile(sub);
    const lang = profile?.language ?? 'fr';
    await getMailer().send({
      to: email,
      template,
      lang,
      params:
        template === 'emailChanged'
          ? { date: formatDate(new Date(), lang, profile?.timeZone ?? 'Europe/Paris') }
          : {},
    });
  } catch (error) {
    logger.warn('SecurityEmailFailed', {
      event: 'SecurityEmailFailed',
      template,
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
};

const audit = (
  action: (typeof AuditAction)[keyof typeof AuditAction],
  sub: string,
  correlationId: string | undefined,
) =>
  writeAudit({
    action,
    actorId: sub,
    targetType: 'user',
    targetId: sub,
    correlationId: correlationId ?? '',
  });

/** The Cognito email cap is reached: raise the 001 flag (sign-up and resend answer 503 too) and answer 503. */
const onEmailCap = async (error: EmailLimitExceededError): Promise<never> => {
  try {
    await setEmailCap();
  } catch (flagError) {
    logger.warn('EmailCapFlagFailed', {
      event: 'EmailCapFlagFailed',
      errorName: flagError instanceof Error ? flagError.name : 'unknown',
    });
  }
  throw new EmailDeliveryUnavailableError({ cause: error });
};

export interface EmailChangeAccepted {
  status: typeof EMAIL_CHANGE_ACCEPTED_STATUS;
  expiresAt: string;
}

/** Step 1 service. */
export const requestEmailChange = async (
  sub: string,
  input: EmailChangeRequest,
  correlationId: string | undefined,
): Promise<EmailChangeAccepted> => {
  const userPoolId = requireEnv('USER_POOL_ID');
  const account = await adminGetAccount(userPoolId, sub);
  if (account.email === undefined) throw new InvalidCredentialsError();
  if (normaliseEmail(input.newEmail) === normaliseEmail(account.email)) {
    throw new ValidationError({
      details: { issues: [{ path: ['body', 'newEmail'], code: 'same_email' }] },
    });
  }
  await assertEmailCapNotSet();
  const requestedAt = new Date();
  const expiresAtSec = ttlFrom(requestedAt, TTL_SECONDS.pendingEmailChange);
  const accepted: EmailChangeAccepted = {
    status: EMAIL_CHANGE_ACCEPTED_STATUS,
    expiresAt: new Date(expiresAtSec * 1000).toISOString(),
  };
  let refreshToken: string | undefined;
  try {
    await proveIdentity(sub, account.email, input.password, input.mfaCode, (t) => {
      refreshToken = t;
    });
    try {
      await adminRequestEmailChange(userPoolId, sub, input.newEmail);
    } catch (error) {
      if (error instanceof EmailAlreadyUsedError) {
        // Neutral path: same body, no code, nothing stored (no information to the caller).
        await audit(AuditAction.EMAIL_CHANGE_CONFLICT, sub, correlationId);
        return accepted;
      }
      if (error instanceof EmailLimitExceededError) return await onEmailCap(error);
      throw error;
    }
  } finally {
    await revoke(refreshToken);
  }
  const item = {
    ...keys.pendingEmailChange(sub),
    [ATTR.ENTITY_TYPE]: 'PendingEmailChange',
    newEmailHmac: await emailHmac(input.newEmail),
    newEmailMasked: maskEmail(normaliseEmail(input.newEmail)),
    requestedAt: requestedAt.toISOString(),
    [ATTR.TTL]: expiresAtSec,
  };
  await getDocClient().send(new PutCommand({ TableName: mainTableName(), Item: item }));
  await audit(AuditAction.EMAIL_CHANGE_REQUESTED, sub, correlationId);
  await notifyOldAddress(sub, account.email, 'emailChangeRequested');
  return accepted;
};

/** Step 2 service. */
export const verifyEmailChange = async (
  sub: string,
  input: EmailChangeVerifyRequest,
  correlationId: string | undefined,
): Promise<{ status: typeof EMAIL_CHANGED_STATUS }> => {
  const userPoolId = requireEnv('USER_POOL_ID');
  const pending = await getPendingEmailChange(sub);
  if (pending === undefined) throw new NotFoundError();
  const account = await adminGetAccount(userPoolId, sub);
  if (account.email === undefined) throw new InvalidCredentialsError();
  let refreshToken: string | undefined;
  try {
    const auth = await proveIdentity(sub, account.email, input.password, input.mfaCode, (t) => {
      refreshToken = t;
    });
    if (auth.accessToken === undefined) throw new InvalidCredentialsError();
    try {
      await verifyEmailAttribute(auth.accessToken, input.code);
    } catch (error) {
      if (error instanceof EmailLimitExceededError) return await onEmailCap(error);
      switch (errorName(error)) {
        case 'CodeMismatchException':
          throw new InvalidVerificationCodeError({ details: { reason: 'mismatch' }, cause: error });
        case 'ExpiredCodeException':
          throw new InvalidVerificationCodeError({ details: { reason: 'expired' }, cause: error });
        case 'NotAuthorizedException':
          // The server token lost its admin scope (pre-token lookup failed closed): not the user's fault.
          logger.error('PreTokenScopeMissing', { event: 'PreTokenScopeMissing' });
          throw new ServiceUnavailableError({ cause: error });
        default:
          throw error;
      }
    }
  } finally {
    await revoke(refreshToken);
  }
  const table = mainTableName();
  const now = new Date().toISOString();
  try {
    await getDocClient().send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: table,
              Key: keys.userProfile(sub),
              UpdateExpression:
                'SET #g1 = :g1, #g2 = :g2, #u = :now, #eds = :delivering REMOVE #esa, #esr ADD #v :one',
              ConditionExpression: 'attribute_exists(PK)',
              ExpressionAttributeNames: {
                '#g1': ATTR.GSI2PK,
                '#g2': ATTR.GSI2SK,
                '#u': ATTR.UPDATED_AT,
                '#v': ATTR.VERSION,
                '#eds': 'emailDeliveryStatus',
                '#esa': 'emailSuppressedAt',
                '#esr': 'emailSuppressedReason',
              },
              ExpressionAttributeValues: {
                ':delivering': 'delivering',
                ':g1': gsi2.email(pending.newEmailHmac).GSI2PK,
                ':g2': gsi2.email(pending.newEmailHmac).GSI2SK,
                ':now': now,
                ':one': 1,
              },
            },
          },
          { Delete: { TableName: table, Key: keys.pendingEmailChange(sub) } },
        ],
      }),
    );
  } catch (error) {
    // Cognito already holds the new address: the PROFILE lookup is repaired by the next sign-in; surface a 401.
    if (errorName(error) === 'TransactionCanceledException')
      throw new UnauthorizedError({ cause: error });
    throw error;
  }
  invalidateSession(sub);
  await audit(AuditAction.EMAIL_CHANGED, sub, correlationId);
  await notifyOldAddress(sub, account.email, 'emailChanged');
  await notifySecurityEvent(sub, 'emailChanged', { eventId: correlationId });
  return { status: EMAIL_CHANGED_STATUS };
};

/** Protected route; the 202 body is identical whether or not a code was sent. */
export const postEmailChange = route<undefined, undefined, EmailChangeRequest>(
  { schemas: { body: EmailChangeRequestSchema }, rateLimit: [EMAIL_CHANGE_RATE_LIMIT] },
  async ({ auth, body, correlationId }) => {
    const accepted = await requestEmailChange(auth.sub, body, correlationId);
    return json(202, accepted, { correlationId });
  },
);

export const postEmailChangeVerify = route<undefined, undefined, EmailChangeVerifyRequest>(
  { schemas: { body: EmailChangeVerifyRequestSchema }, rateLimit: [EMAIL_VERIFY_RATE_LIMIT] },
  async ({ auth, body, correlationId }) =>
    ok(await verifyEmailChange(auth.sub, body, correlationId), { correlationId }),
);
