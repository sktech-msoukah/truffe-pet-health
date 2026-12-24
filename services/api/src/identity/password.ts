// POST /v1/me/password [US-005] [FR-012] [FR-002] [NFR-014]: change of password by the signed-in user (CL-09).
// Per-account limit `password-sub` (5 per 15 min). The current password is checked by a server re-authentication on
// the server app client (`reauth.ts`): tokens or a TOTP challenge both prove the password (the challenge is
// abandoned). The new password is then set with `AdminSetUserPassword(Permanent)`; a wrong current password gives
// 400 `INVALID_CREDENTIALS`, a rule violation 400 `VALIDATION_FAILED` (`password_rule`). The re-authentication
// refresh token is revoked, then a security email (best effort, CL-10) and the audit entry `auth.password.changed`.
// No password, token or email address is logged.
import {
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  ChangePasswordRequestSchema,
  type ChangePasswordRequest,
} from '@truffe-pet-health/shared/api/me';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { writeAudit } from '../platform/audit.ts';
import { InvalidCredentialsError, ValidationError } from '../platform/errors.ts';
import { noContent } from '../platform/http.ts';
import { notifySecurityEvent } from '../notifications/security.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { cognitoClient } from './cognito.ts';
import { getMailer } from './mail/mailer.ts';
import { getProfile } from './profile.ts';
import { clearLockoutAfterReauth, reauthenticate, refreshTokenOf, revoke } from './reauth.ts';

/** Per-account limit of the route (data-model 2.6, scope `password-sub`). */
export const PASSWORD_RATE_LIMIT: RateLimitOptions = {
  scope: 'password-sub',
  key: 'sub',
  ...IDENTITY_LIMITS.changePassword,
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
const notifyPasswordChanged = async (sub: string, email: string, at: Date): Promise<void> => {
  try {
    const profile = await getProfile(sub);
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

/** Re-checks the current password, then sets the new one. Rule violations give 400 `password_rule`. */
export const changePassword = async (
  sub: string,
  input: ChangePasswordRequest,
): Promise<string> => {
  const email = await accountEmail(sub);
  if (email === undefined) throw new InvalidCredentialsError();
  let refreshToken: string | undefined;
  try {
    // Tokens or an MFA challenge both prove the password; the challenge is simply abandoned.
    const result = await reauthenticate({ username: email, password: input.currentPassword });
    refreshToken = refreshTokenOf(result);
    await clearLockoutAfterReauth(sub, result);
  } finally {
    await revoke(refreshToken);
  }
  try {
    await cognitoClient.send(
      new AdminSetUserPasswordCommand({
        UserPoolId: userPoolId(),
        Username: sub,
        Password: input.newPassword,
        Permanent: true,
      }),
    );
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === 'InvalidPasswordException' || error.name === 'InvalidParameterException')
    ) {
      throw new ValidationError({
        details: { issues: [{ path: ['newPassword'], code: 'password_rule' }] },
        cause: error,
      });
    }
    throw error;
  }
  return email;
};

/** Protected route; body validated with `ChangePasswordRequestSchema` (400 `VALIDATION_FAILED` otherwise). */
export const postPassword = route<undefined, undefined, ChangePasswordRequest>(
  { schemas: { body: ChangePasswordRequestSchema }, rateLimit: [PASSWORD_RATE_LIMIT] },
  async ({ auth, body, correlationId }) => {
    const { sub } = auth;
    const email = await changePassword(sub, body);
    const changedAt = new Date();
    await notifyPasswordChanged(sub, email, changedAt);
    await notifySecurityEvent(sub, 'passwordChanged', { at: changedAt, eventId: correlationId });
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
