// POST /v1/me/deletion [US-011] [FR-023] [FR-024] [FR-025] [NFR-009] [NFR-011] (CL-10): deletes the account.
// Order: server re-authentication (password, plus the TOTP code when the account has MFA; a wrong or missing secret is
// 400 INVALID_CREDENTIALS and nothing is written; the re-authentication refresh token is revoked in a `finally`), then the
// address (`AdminGetUser`) and language, then `startAccountDeletion(trigger 'user')`. Allowed while acceptances are
// pending (limited mode). Per-account limit `deletion-sub` (5 per 15 min). No password, code, token or address is logged.
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import {
  DELETION_REQUESTED_STATUS,
  DeletionRequestSchema,
  type DeletionAccepted,
  type DeletionRequest,
} from '@truffe-pet-health/shared/api/account';
import { ACCOUNT_LIMITS } from '@truffe-pet-health/shared/account/limits';
import type { Lang } from '@truffe-pet-health/shared/model/keys';
import { cognitoClient } from '../identity/cognito.ts';
import { getProfile } from '../identity/profile.ts';
import {
  clearLockoutAfterReauth,
  reauthenticate,
  refreshTokenOf,
  revoke,
} from '../identity/reauth.ts';
import { InvalidCredentialsError } from '../platform/errors.ts';
import { json } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { startAccountDeletion } from './deletion.ts';

/** Per-account limit of the route (data-model 2.6, scope `deletion-sub`). */
export const DELETION_RATE_LIMIT: RateLimitOptions = {
  scope: 'deletion-sub',
  key: 'sub',
  ...ACCOUNT_LIMITS.deletion,
};

const userPoolId = (): string => {
  const value = process.env.USER_POOL_ID;
  if (!value) throw new Error('Missing environment variable USER_POOL_ID');
  return value;
};

const accountEmail = async (sub: string): Promise<string | undefined> => {
  const out = await cognitoClient.send(
    new AdminGetUserCommand({ UserPoolId: userPoolId(), Username: sub }),
  );
  return out.UserAttributes?.find((a) => a.Name === 'email')?.Value;
};

/** Proves the password (and the code when given); an unanswered MFA challenge is a failure. */
const proveIdentity = async (sub: string, email: string, input: DeletionRequest): Promise<void> => {
  let refreshToken: string | undefined;
  try {
    const result = await reauthenticate({
      username: email,
      password: input.password,
      ...(input.mfaCode !== undefined && { code: input.mfaCode }),
    });
    refreshToken = refreshTokenOf(result);
    await clearLockoutAfterReauth(sub, result);
    if (result.kind !== 'tokens') {
      throw new InvalidCredentialsError({ details: { reason: 'mfa_code_required' } });
    }
  } finally {
    await revoke(refreshToken);
  }
};

export const postDeletion = route<undefined, undefined, DeletionRequest>(
  {
    allowPendingAcceptances: true,
    schemas: { body: DeletionRequestSchema },
    rateLimit: [DELETION_RATE_LIMIT],
  },
  async ({ auth, body, correlationId }) => {
    const { sub } = auth;
    const email = await accountEmail(sub);
    if (email === undefined) throw new InvalidCredentialsError();
    await proveIdentity(sub, email, body);
    const profile = await getProfile(sub);
    const lang: Lang = profile?.language ?? 'fr';
    const result = await startAccountDeletion(sub, {
      trigger: 'user',
      actorId: sub,
      email,
      lang,
      ...(correlationId !== undefined && correlationId !== '' && { correlationId }),
    });
    const requestedAt = result.started
      ? result.requestedAt
      : typeof profile?.deletionRequestedAt === 'string'
        ? profile.deletionRequestedAt
        : new Date().toISOString();
    const accepted: DeletionAccepted = { status: DELETION_REQUESTED_STATUS, requestedAt };
    return json(202, accepted, { correlationId });
  },
);
