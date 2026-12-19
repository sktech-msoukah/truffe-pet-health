// MFA handlers [US-006] [FR-013] [FR-015] [NFR-009] [NFR-014] (CL-09, server-authoritative).
//  - POST /v1/me/mfa/sync: reads the real TOTP state with `AdminGetUser` (`UserMFASettingList`); when it differs from
//    PROFILE.mfaEnabled the profile is updated, the change audited and a security email sent. Idempotent.
//  - POST /v1/me/mfa/disable: per-account limit `mfa-disable-sub`; re-authenticates through the server app client
//    (`ADMIN_USER_PASSWORD_AUTH` then the `SOFTWARE_TOKEN_MFA` challenge), revokes the refresh token it obtained,
//    then `AdminSetUserMFAPreference` (TOTP disabled, not preferred). Wrong password or code: 400
//    `INVALID_CREDENTIALS` + audit `auth.mfa.disable.failed`; locked account (pre-auth `TOO_MANY_ATTEMPTS`): 429.
// No password, code, token or email address is logged or audited.
import {
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  AdminSetUserMFAPreferenceCommand,
  RevokeTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  MfaDisableRequestSchema,
  type MfaDisableRequest,
  type MfaStateResponse,
} from '@truffe-pet-health/shared/api/me';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { writeAudit } from '../platform/audit.ts';
import {
  InvalidCredentialsError,
  MfaNotEnabledError,
  RateLimitedError,
  UnauthorizedError,
} from '../platform/errors.ts';
import { ok } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { cognitoClient, mapCognitoError } from './cognito.ts';
import { getMailer } from './mail/mailer.ts';
import { getProfile, setMfaEnabled } from './profile.ts';

/** Per-account limit of `POST /v1/me/mfa/disable` (data-model 2.6, scope `mfa-disable-sub`). */
export const MFA_DISABLE_RATE_LIMIT: RateLimitOptions = {
  scope: 'mfa-disable-sub',
  key: 'sub',
  ...IDENTITY_LIMITS.mfaDisable,
};

export const SOFTWARE_TOKEN_MFA = 'SOFTWARE_TOKEN_MFA';

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

interface Account {
  email: string | undefined;
  totpEnabled: boolean;
}

/** Real account state from Cognito: verified email and whether TOTP MFA is enabled. */
const readAccount = async (sub: string): Promise<Account> => {
  const out = await cognitoClient.send(
    new AdminGetUserCommand({ UserPoolId: requireEnv('USER_POOL_ID'), Username: sub }),
  );
  return {
    email: out.UserAttributes?.find((a) => a.Name === 'email')?.Value,
    totpEnabled: (out.UserMFASettingList ?? []).includes(SOFTWARE_TOKEN_MFA),
  };
};

const formatInstant = (at: Date, lang: string, timeZone: string) => {
  try {
    return {
      date: at.toLocaleDateString(lang, { timeZone, dateStyle: 'long' }),
      time: at.toLocaleTimeString(lang, { timeZone, timeStyle: 'short' }),
    };
  } catch {
    return { date: at.toISOString().slice(0, 10), time: `${at.toISOString().slice(11, 16)} UTC` };
  }
};

/** Security email (FR-015), never fails the request: the change is already done. */
const notifyMfaChange = async (
  sub: string,
  email: string | undefined,
  template: 'mfaEnabled' | 'mfaDisabled',
  at: Date,
): Promise<void> => {
  try {
    if (email === undefined) return;
    const profile = await getProfile(sub);
    const lang = profile?.language ?? 'fr';
    await getMailer().send({
      to: email,
      template,
      lang,
      params: formatInstant(at, lang, profile?.timeZone ?? 'Europe/Paris'),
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
  bestEffort = false,
) =>
  writeAudit(
    { action, actorId: sub, targetType: 'user', targetId: sub, correlationId: correlationId ?? '' },
    { bestEffort },
  );

/** `POST /v1/me/mfa/sync`: records the MFA state the client set with Cognito. Idempotent. */
export const syncMfaState = async (
  sub: string,
  correlationId: string | undefined,
): Promise<MfaStateResponse> => {
  const [account, profile] = await Promise.all([readAccount(sub), getProfile(sub)]);
  if (profile === undefined) throw new UnauthorizedError();
  const mfaEnabled = account.totpEnabled;
  if (profile.mfaEnabled === mfaEnabled) return { mfaEnabled, changed: false };
  await setMfaEnabled(sub, mfaEnabled);
  await audit(mfaEnabled ? AuditAction.MFA_ENABLED : AuditAction.MFA_DISABLED, sub, correlationId);
  await notifyMfaChange(sub, account.email, mfaEnabled ? 'mfaEnabled' : 'mfaDisabled', new Date());
  return { mfaEnabled, changed: true };
};

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string'
    ? err.name
    : undefined;

/** Pre-authentication trigger lockout (`TOO_MANY_ATTEMPTS`) and Cognito throttling give 429, wrong secrets 400. */
const mapReauthError = (err: unknown): unknown => {
  const message = typeof err === 'object' && err !== null && 'message' in err ? String(err.message) : '';
  if (errorName(err) === 'UserLambdaValidationException' && message.includes('TOO_MANY_ATTEMPTS')) {
    return new RateLimitedError({ cause: err });
  }
  switch (errorName(err)) {
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
    case 'CodeMismatchException':
    case 'ExpiredCodeException':
      return new InvalidCredentialsError({ cause: err });
    default:
      return mapCognitoError(err);
  }
};

const reauth = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    throw mapReauthError(err);
  }
};

const revokeRefreshToken = async (clientId: string, token: string | undefined): Promise<void> => {
  if (token === undefined) return;
  try {
    await cognitoClient.send(new RevokeTokenCommand({ ClientId: clientId, Token: token }));
  } catch (error) {
    // The re-authentication tokens are short lived and never leave the server; log and continue.
    logger.warn('MfaReauthRevokeFailed', {
      event: 'MfaReauthRevokeFailed',
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
};

/** Re-authenticates with password + TOTP code on the server client. Returns the refresh token to revoke. */
const reauthenticate = async (
  clientId: string,
  email: string,
  input: MfaDisableRequest,
): Promise<{ refreshToken: string | undefined }> => {
  const poolId = requireEnv('USER_POOL_ID');
  const first = await reauth(() =>
    cognitoClient.send(
      new AdminInitiateAuthCommand({
        UserPoolId: poolId,
        ClientId: clientId,
        AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: email, PASSWORD: input.password },
      }),
    ),
  );
  if (first.ChallengeName !== SOFTWARE_TOKEN_MFA || first.Session === undefined) {
    // No TOTP challenge: Cognito has no MFA for this user (profile out of date) or another challenge is pending.
    await revokeRefreshToken(clientId, first.AuthenticationResult?.RefreshToken);
    if (first.AuthenticationResult !== undefined) throw new MfaNotEnabledError();
    throw new InvalidCredentialsError();
  }
  const second = await reauth(() =>
    cognitoClient.send(
      new AdminRespondToAuthChallengeCommand({
        UserPoolId: poolId,
        ClientId: clientId,
        ChallengeName: SOFTWARE_TOKEN_MFA,
        Session: first.Session,
        ChallengeResponses: { USERNAME: email, SOFTWARE_TOKEN_MFA_CODE: input.code },
      }),
    ),
  );
  return { refreshToken: second.AuthenticationResult?.RefreshToken };
};

/** `POST /v1/me/mfa/disable` service. */
export const disableMfa = async (
  sub: string,
  input: MfaDisableRequest,
  correlationId: string | undefined,
): Promise<MfaStateResponse> => {
  const profile = await getProfile(sub);
  if (profile === undefined) throw new UnauthorizedError();
  if (!profile.mfaEnabled) throw new MfaNotEnabledError();
  const clientId = requireEnv('SERVER_CLIENT_ID');
  const account = await readAccount(sub);
  if (account.email === undefined) throw new InvalidCredentialsError();
  let refreshToken: string | undefined;
  try {
    ({ refreshToken } = await reauthenticate(clientId, account.email, input));
  } catch (error) {
    if (error instanceof InvalidCredentialsError) {
      await audit(AuditAction.MFA_DISABLE_FAILED, sub, correlationId, true);
    }
    throw error;
  }
  await revokeRefreshToken(clientId, refreshToken);
  await cognitoClient.send(
    new AdminSetUserMFAPreferenceCommand({
      UserPoolId: requireEnv('USER_POOL_ID'),
      Username: sub,
      SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    }),
  );
  await setMfaEnabled(sub, false);
  await audit(AuditAction.MFA_DISABLED, sub, correlationId);
  await notifyMfaChange(sub, account.email, 'mfaDisabled', new Date());
  return { mfaEnabled: false, changed: true };
};

/** Protected route, no body. */
export const postMfaSync = route({}, async ({ auth, correlationId }) =>
  ok(await syncMfaState(auth.sub, correlationId), { correlationId }),
);

/** Protected route; body validated with `MfaDisableRequestSchema`. */
export const postMfaDisable = route<undefined, undefined, MfaDisableRequest>(
  { schemas: { body: MfaDisableRequestSchema }, rateLimit: [MFA_DISABLE_RATE_LIMIT] },
  async ({ auth, body, correlationId }) =>
    ok(await disableMfa(auth.sub, body, correlationId), { correlationId }),
);
