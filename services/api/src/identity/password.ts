// POST /v1/me/password [US-005] [FR-012] [FR-002] [NFR-014]: change of password by the signed-in user.
// Per-account limit `password-sub` (5 per 15 min). Cognito `ChangePassword` is called with the caller's raw access
// token (Authorization header): a wrong current password gives 400 `INVALID_CREDENTIALS` (mapped in cognito.ts).
// Then a security email in the account language (best effort, CL-10) and the audit entry `auth.password.changed`.
// No password, token or email address is logged.
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import {
  ChangePasswordRequestSchema,
  type ChangePasswordRequest,
} from '@truffe-pet-health/shared/api/me';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { writeAudit } from '../platform/audit.ts';
import { UnauthorizedError } from '../platform/errors.ts';
import { noContent } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { changePassword, cognitoClient } from './cognito.ts';
import { getMailer } from './mail/mailer.ts';
import { getProfile } from './profile.ts';

/** Per-account limit of the route (data-model 2.6, scope `password-sub`). */
export const PASSWORD_RATE_LIMIT: RateLimitOptions = {
  scope: 'password-sub',
  key: 'sub',
  ...IDENTITY_LIMITS.changePassword,
};

const BEARER = /^Bearer\s+(\S+)$/i;

/** Raw access token of the request (Cognito `ChangePassword` needs it). The authorizer already verified it. */
export const bearerToken = (headers: Record<string, string | undefined>): string => {
  const value = headers.authorization ?? headers.Authorization;
  const token = value === undefined ? undefined : BEARER.exec(value)?.[1];
  if (token === undefined) throw new UnauthorizedError();
  return token;
};

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

/** Verified email of the account, read from Cognito (the access token carries none). */
const accountEmail = async (sub: string): Promise<string | undefined> => {
  const out = await cognitoClient.send(
    new AdminGetUserCommand({ UserPoolId: userPoolId(), Username: sub }),
  );
  return out.UserAttributes?.find((a) => a.Name === 'email')?.Value;
};

const formatInstant = (at: Date, lang: string, timeZone: string) => {
  const opts = { timeZone };
  try {
    return {
      date: at.toLocaleDateString(lang, { ...opts, dateStyle: 'long' }),
      time: at.toLocaleTimeString(lang, { ...opts, timeStyle: 'short' }),
    };
  } catch {
    return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) + ' UTC' };
  }
};

/** Security email, never fails the request (the password is already changed). */
const notifyPasswordChanged = async (sub: string, at: Date): Promise<void> => {
  try {
    const [profile, email] = await Promise.all([getProfile(sub), accountEmail(sub)]);
    if (email === undefined) return;
    const lang = profile?.language ?? 'fr';
    await getMailer().send({
      to: email,
      template: 'passwordChanged',
      lang,
      params: formatInstant(at, lang, profile?.timeZone ?? 'Europe/Paris'),
    });
  } catch (error) {
    logger.warn('SecurityEmailFailed', {
      event: 'SecurityEmailFailed',
      template: 'passwordChanged',
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
};

/** Protected route; body validated with `ChangePasswordRequestSchema` (400 `VALIDATION_FAILED` otherwise). */
export const postPassword = route<undefined, undefined, ChangePasswordRequest>(
  { schemas: { body: ChangePasswordRequestSchema }, rateLimit: [PASSWORD_RATE_LIMIT] },
  async ({ auth, body, event, correlationId }) => {
    const { sub } = auth;
    await changePassword(bearerToken(event.headers), body.currentPassword, body.newPassword);
    await notifyPasswordChanged(sub, new Date());
    await writeAudit({
      action: AuditAction.PASSWORD_CHANGED,
      actorId: sub,
      targetType: 'user',
      targetId: sub,
      correlationId: correlationId ?? '',
    });
    return noContent({ correlationId });
  },
);
