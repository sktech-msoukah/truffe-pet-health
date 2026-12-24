// MFA handlers [US-006] [FR-013] [FR-015] [NFR-009] [NFR-014] (CL-09, server-authoritative).
//  - POST /v1/me/mfa/setup: 409 when TOTP is on; password proof on the server client; AssociateSoftwareToken; returns
//    the secret (never logged). POST /v1/me/mfa/enable: password proof, VerifySoftwareToken, TOTP enabled + preferred,
//    profile, audit, email. Both share the limit `mfa-enable-sub`.
//  - POST /v1/me/mfa/disable: per-account limit `mfa-disable-sub`; re-authenticates through the server app client
//    (`ADMIN_USER_PASSWORD_AUTH` then the `SOFTWARE_TOKEN_MFA` challenge), revokes the refresh token it obtained,
//    then `AdminSetUserMFAPreference` (TOTP disabled, not preferred). Wrong password or code: 400
//    `INVALID_CREDENTIALS` + audit `auth.mfa.disable.failed`; locked account (pre-auth `TOO_MANY_ATTEMPTS`): 429.
// No password, code, token or email address is logged or audited.
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  AssociateSoftwareTokenCommand,
  VerifySoftwareTokenCommand,
  AdminSetUserMFAPreferenceCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  MfaDisableRequestSchema,
  MfaEnableRequestSchema,
  MfaSetupRequestSchema,
  type MfaDisableRequest,
  type MfaEnableRequest,
  type MfaSetupRequest,
  type MfaSetupResponse,
  type MfaStateResponse,
} from '@truffe-pet-health/shared/api/me';
import { STAFF_GROUPS } from '@truffe-pet-health/shared/api/whoami';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { IDENTITY_LIMITS } from '@truffe-pet-health/shared/identity/limits';
import { notifySecurityEvent } from '../notifications/security.ts';
import { writeAudit } from '../platform/audit.ts';
import {
  InvalidCredentialsError,
  MfaAlreadyEnabledError,
  MfaNotEnabledError,
  ServiceUnavailableError,
  StaffMfaRequiredError,
  UnauthorizedError,
} from '../platform/errors.ts';
import { ok } from '../platform/http.ts';
import { logger, metrics } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { invalidateSession } from '../platform/middleware/session-guard.ts';
import { cognitoClient, mapCognitoError } from './cognito.ts';
import { getMailer } from './mail/mailer.ts';
import { getProfile, setMfaEnabled } from './profile.ts';
import {
  SOFTWARE_TOKEN_MFA,
  refreshTokenOf,
  reauthenticate,
  revoke,
  type ReauthResult,
} from './reauth.ts';

/** Per-account limit of `POST /v1/me/mfa/disable` (data-model 2.6, scope `mfa-disable-sub`). */
export const MFA_DISABLE_RATE_LIMIT: RateLimitOptions = {
  scope: 'mfa-disable-sub',
  key: 'sub',
  ...IDENTITY_LIMITS.mfaDisable,
};

/** Shared per-account limit of setup and enable (data-model 2.6, scope `mfa-enable-sub`). */
export const MFA_ENABLE_RATE_LIMIT: RateLimitOptions = {
  scope: 'mfa-enable-sub',
  key: 'sub',
  ...IDENTITY_LIMITS.mfaEnable,
};

export { SOFTWARE_TOKEN_MFA };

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

/** Password proof for setup/enable: MFA is off, so Cognito must answer with tokens (an MFA challenge means it is on). */
const reauthWithoutMfa = async (
  email: string,
  password: string,
  onRefreshToken: (token: string | undefined) => void,
): Promise<ReauthResult> => {
  const result = await reauthenticate({ username: email, password });
  onRefreshToken(refreshTokenOf(result)); // revoked by the caller even when the check below throws
  if (result.kind !== 'tokens' || result.accessToken === undefined) {
    throw new MfaAlreadyEnabledError();
  }
  return result;
};

/**
 * Cognito is the source of truth for the MFA state (M1): aligns `PROFILE.mfaEnabled` with it. Best effort, never
 * throws (the caller is about to answer 409 or has already changed Cognito).
 */
const repairProfileMfa = async (sub: string, cognitoEnabled: boolean): Promise<void> => {
  try {
    const profile = await getProfile(sub);
    if (profile === undefined || profile.mfaEnabled === cognitoEnabled) return;
    await setMfaEnabled(sub, cognitoEnabled);
    invalidateSession(sub);
    logger.warn('MfaProfileRepaired', { event: 'MfaProfileRepaired', mfaEnabled: cognitoEnabled });
  } catch (error) {
    logger.warn('MfaProfileRepairFailed', {
      event: 'MfaProfileRepairFailed',
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
};

/**
 * Cognito already changed the MFA state: a failing profile write must neither fail the request nor skip the audit
 * entry and the security email (NFR-014, FR-015). Logged + metric; `repairProfileMfa` realigns the profile later.
 */
const syncProfileAfterCognito = async (sub: string, mfaEnabled: boolean): Promise<void> => {
  try {
    await setMfaEnabled(sub, mfaEnabled);
  } catch (error) {
    logger.error('MfaProfileWriteFailed', {
      event: 'MfaProfileWriteFailed',
      mfaEnabled,
      errorName: error instanceof Error ? error.name : 'unknown',
    });
    metrics.addMetric('MfaProfileWriteFailed', 'Count', 1);
    metrics.publishStoredMetrics();
  }
  invalidateSession(sub);
};

const mapTotpError = (error: unknown): unknown => {
  const name =
    typeof error === 'object' && error !== null && 'name' in error ? error.name : undefined;
  if (name === 'NotAuthorizedException') {
    // The server token lost its admin scope (pre-token lookup failed closed): not the user's fault (m9).
    logger.error('PreTokenScopeMissing', { event: 'PreTokenScopeMissing' });
    return new ServiceUnavailableError({ cause: error });
  }
  if (name === 'EnableSoftwareTokenMFAException' || name === 'CodeMismatchException') {
    return new InvalidCredentialsError({ cause: error });
  }
  return mapCognitoError(error);
};

/** `POST /v1/me/mfa/setup` service: returns a fresh TOTP secret (never logged, never stored). */
export const setupMfa = async (sub: string, input: MfaSetupRequest): Promise<MfaSetupResponse> => {
  const account = await readAccount(sub);
  if (account.totpEnabled) {
    await repairProfileMfa(sub, true);
    throw new MfaAlreadyEnabledError();
  }
  if (account.email === undefined) throw new InvalidCredentialsError();
  let refreshToken: string | undefined;
  try {
    const auth = await reauthWithoutMfa(account.email, input.password, (token) => {
      refreshToken = token;
    });
    refreshToken = refreshTokenOf(auth);
    const out = await cognitoClient
      .send(
        new AssociateSoftwareTokenCommand({
          AccessToken: auth.kind === 'tokens' ? auth.accessToken : undefined,
        }),
      )
      .catch((error: unknown) => {
        throw mapTotpError(error);
      });
    if (out.SecretCode === undefined) throw new InvalidCredentialsError();
    return { secretCode: out.SecretCode };
  } finally {
    await revoke(refreshToken);
  }
};

/** `POST /v1/me/mfa/enable` service. */
export const enableMfa = async (
  sub: string,
  input: MfaEnableRequest,
  correlationId: string | undefined,
): Promise<MfaStateResponse> => {
  const account = await readAccount(sub);
  if (account.totpEnabled) {
    await repairProfileMfa(sub, true);
    throw new MfaAlreadyEnabledError();
  }
  if (account.email === undefined) throw new InvalidCredentialsError();
  let refreshToken: string | undefined;
  try {
    const auth = await reauthWithoutMfa(account.email, input.password, (token) => {
      refreshToken = token;
    });
    refreshToken = refreshTokenOf(auth);
    const verified = await cognitoClient
      .send(
        new VerifySoftwareTokenCommand({
          AccessToken: auth.kind === 'tokens' ? auth.accessToken : undefined,
          UserCode: input.code,
          FriendlyDeviceName: 'Truffe',
        }),
      )
      .catch((error: unknown) => {
        throw mapTotpError(error);
      });
    if (verified.Status !== 'SUCCESS') throw new InvalidCredentialsError();
    await cognitoClient.send(
      new AdminSetUserMFAPreferenceCommand({
        UserPoolId: requireEnv('USER_POOL_ID'),
        Username: sub,
        SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true },
      }),
    );
  } finally {
    await revoke(refreshToken);
  }
  await syncProfileAfterCognito(sub, true);
  await audit(AuditAction.MFA_ENABLED, sub, correlationId);
  await notifyMfaChange(sub, account.email, 'mfaEnabled', new Date());
  await notifySecurityEvent(sub, 'mfaEnabled', { eventId: correlationId });
  return { mfaEnabled: true, changed: true };
};

/** Live staff check (CL-16): the token claim may be stale, so Cognito is asked (paginated). */
const holdsStaffRole = async (sub: string): Promise<boolean> => {
  let token: string | undefined;
  do {
    const page = await cognitoClient.send(
      new AdminListGroupsForUserCommand({
        UserPoolId: requireEnv('USER_POOL_ID'),
        Username: sub,
        NextToken: token,
      }),
    );
    if (
      (page?.Groups ?? []).some((g) => g.GroupName && STAFF_GROUPS.some((s) => s === g.GroupName))
    ) {
      return true;
    }
    token = page?.NextToken;
  } while (token !== undefined);
  return false;
};

/** `POST /v1/me/mfa/disable` service. */
export const disableMfa = async (
  sub: string,
  input: MfaDisableRequest,
  correlationId: string | undefined,
): Promise<MfaStateResponse> => {
  // FR-014 / CL-16: staff keep TOTP; answered before re-authentication so no credential is verified or consumed.
  if (await holdsStaffRole(sub)) throw new StaffMfaRequiredError();
  const profile = await getProfile(sub);
  if (profile === undefined) throw new UnauthorizedError();
  // Cognito is authoritative (M1): a stale profile must not block disabling an active factor.
  const account = await readAccount(sub);
  if (!account.totpEnabled) {
    await repairProfileMfa(sub, false);
    throw new MfaNotEnabledError();
  }
  if (account.email === undefined) throw new InvalidCredentialsError();
  let refreshToken: string | undefined;
  try {
    const result = await reauthenticate({
      username: account.email,
      password: input.password,
      code: input.code,
    });
    refreshToken = refreshTokenOf(result);
    // Tokens without a TOTP challenge: Cognito has no MFA for this user (profile out of date).
    if (result.kind !== 'tokens' || !result.viaMfa) {
      await repairProfileMfa(sub, false);
      throw new MfaNotEnabledError();
    }
  } catch (error) {
    if (error instanceof InvalidCredentialsError) {
      await audit(AuditAction.MFA_DISABLE_FAILED, sub, correlationId, true);
    }
    throw error;
  } finally {
    await revoke(refreshToken);
  }
  await cognitoClient.send(
    new AdminSetUserMFAPreferenceCommand({
      UserPoolId: requireEnv('USER_POOL_ID'),
      Username: sub,
      SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    }),
  );
  await syncProfileAfterCognito(sub, false);
  await audit(AuditAction.MFA_DISABLED, sub, correlationId);
  await notifyMfaChange(sub, account.email, 'mfaDisabled', new Date());
  await notifySecurityEvent(sub, 'mfaDisabled', { eventId: correlationId });
  return { mfaEnabled: false, changed: true };
};

/** Protected route; body validated with `MfaSetupRequestSchema`. */
export const mfaSetupRouteOptions = {
  schemas: { body: MfaSetupRequestSchema },
  rateLimit: [MFA_ENABLE_RATE_LIMIT],
};
export const postMfaSetup = route<undefined, undefined, MfaSetupRequest>(
  mfaSetupRouteOptions,
  async ({ auth, body, correlationId }) => ok(await setupMfa(auth.sub, body), { correlationId }),
);

/** Protected route; body validated with `MfaEnableRequestSchema`. */
export const mfaEnableRouteOptions = {
  schemas: { body: MfaEnableRequestSchema },
  rateLimit: [MFA_ENABLE_RATE_LIMIT],
};
export const postMfaEnable = route<undefined, undefined, MfaEnableRequest>(
  mfaEnableRouteOptions,
  async ({ auth, body, correlationId }) =>
    ok(await enableMfa(auth.sub, body, correlationId), { correlationId }),
);

/** Protected route; body validated with `MfaDisableRequestSchema`. */
export const postMfaDisable = route<undefined, undefined, MfaDisableRequest>(
  { schemas: { body: MfaDisableRequestSchema }, rateLimit: [MFA_DISABLE_RATE_LIMIT] },
  async ({ auth, body, correlationId }) =>
    ok(await disableMfa(auth.sub, body, correlationId), { correlationId }),
);
