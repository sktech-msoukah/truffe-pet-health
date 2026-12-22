// Server-side re-authentication [US-005] [US-006] [FR-012] [FR-015] [NFR-009] (CL-09, plan D5).
// The web client token no longer carries the admin scope, so sensitive actions (password change, MFA disable) prove
// the password (and the TOTP code when asked) through the SERVER app client with `ADMIN_USER_PASSWORD_AUTH`.
// Wrong secrets give `InvalidCredentialsError` (400), the pre-authentication lockout (`TOO_MANY_ATTEMPTS`) and
// Cognito throttling give `RateLimitedError` (429). Tokens obtained here never leave the server: callers revoke the
// refresh token with `revoke` in a `finally`. No password, code or token is logged.
import {
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  RevokeTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { InvalidCredentialsError, RateLimitedError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { cognitoClient, mapCognitoError } from './cognito.ts';

export const SOFTWARE_TOKEN_MFA = 'SOFTWARE_TOKEN_MFA';

export interface ReauthInput {
  /** Sign-in name of the account (its email). */
  username: string;
  password: string;
  /** TOTP code; when given, the `SOFTWARE_TOKEN_MFA` challenge is answered. */
  code?: string;
}

export type ReauthResult =
  | {
      kind: 'tokens';
      accessToken: string | undefined;
      refreshToken: string | undefined;
      /** True when the tokens were issued after the TOTP challenge was answered with `code`. */
      viaMfa: boolean;
    }
  | { kind: 'mfa'; session: string };

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string'
    ? err.name
    : undefined;

/** Pre-authentication lockout (`TOO_MANY_ATTEMPTS`) and throttling give 429, wrong secrets 400. */
export const mapReauthError = (err: unknown): unknown => {
  const message =
    typeof err === 'object' && err !== null && 'message' in err ? String(err.message) : '';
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

const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    throw mapReauthError(err);
  }
};

/** Proves the password (and the TOTP code when `code` is given) on the server client. */
export const reauthenticate = async (input: ReauthInput): Promise<ReauthResult> => {
  const poolId = requireEnv('USER_POOL_ID');
  const clientId = requireEnv('SERVER_CLIENT_ID');
  const first = await guarded(() =>
    cognitoClient.send(
      new AdminInitiateAuthCommand({
        UserPoolId: poolId,
        ClientId: clientId,
        AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
        AuthParameters: { USERNAME: input.username, PASSWORD: input.password },
      }),
    ),
  );
  if (first.AuthenticationResult !== undefined) {
    return {
      kind: 'tokens',
      accessToken: first.AuthenticationResult.AccessToken,
      refreshToken: first.AuthenticationResult.RefreshToken,
      viaMfa: false,
    };
  }
  if (first.ChallengeName !== SOFTWARE_TOKEN_MFA || first.Session === undefined) {
    // Any other challenge (new password, MFA setup...) is not a valid re-authentication.
    throw new InvalidCredentialsError();
  }
  const { code } = input;
  const { Session: session } = first;
  if (code === undefined) return { kind: 'mfa', session };
  const second = await guarded(() =>
    cognitoClient.send(
      new AdminRespondToAuthChallengeCommand({
        UserPoolId: poolId,
        ClientId: clientId,
        ChallengeName: SOFTWARE_TOKEN_MFA,
        Session: session,
        ChallengeResponses: { USERNAME: input.username, SOFTWARE_TOKEN_MFA_CODE: code },
      }),
    ),
  );
  return {
    kind: 'tokens',
    accessToken: second.AuthenticationResult?.AccessToken,
    refreshToken: second.AuthenticationResult?.RefreshToken,
    viaMfa: true,
  };
};

/** Revokes the refresh token obtained by `reauthenticate` (best effort: the tokens never leave the server). */
export const revoke = async (refreshToken: string | undefined): Promise<void> => {
  if (refreshToken === undefined) return;
  try {
    await cognitoClient.send(
      new RevokeTokenCommand({ ClientId: requireEnv('SERVER_CLIENT_ID'), Token: refreshToken }),
    );
  } catch (error) {
    logger.warn('ReauthRevokeFailed', {
      event: 'ReauthRevokeFailed',
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
};

/** Refresh token to revoke, whatever the result. */
export const refreshTokenOf = (result: ReauthResult): string | undefined =>
  result.kind === 'tokens' ? result.refreshToken : undefined;

/**
 * m3: after a correct password whose MFA challenge was abandoned (post-auth never ran), the pre-auth counter would keep
 * the attempt; clear the known-user lockout. Best effort.
 */
export const clearLockoutAfterReauth = async (sub: string, result: ReauthResult): Promise<void> => {
  if (result.kind !== 'mfa') return;
  try {
    const key = keys.signInLockout(sub);
    // ASVS F-1: undo only this call's own pre-auth increment; never reset the counter (TOTP guesses stay bounded).
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: key.PK, SK: key.SK },
        UpdateExpression: 'SET failedAttempts = failedAttempts - :one',
        ConditionExpression: 'failedAttempts > :zero AND attribute_not_exists(lockedUntil)',
        ExpressionAttributeValues: { ':one': 1, ':zero': 0 },
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') return;
    logger.warn('ReauthLockoutClearFailed', {
      event: 'ReauthLockoutClearFailed',
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
};
