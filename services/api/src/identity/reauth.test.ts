// Tests of the server re-authentication helper [US-005] [FR-012] [FR-015] [NFR-009] (CL-09).
import {
  AdminInitiateAuthCommand,
  AdminRespondToAuthChallengeCommand,
  CognitoIdentityProviderClient,
  RevokeTokenCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { InvalidCredentialsError, RateLimitedError } from '../platform/errors.ts';
import { clearLockoutAfterReauth, reauthenticate, refreshTokenOf, revoke } from './reauth.ts';

const cognito = mockClient(CognitoIdentityProviderClient);
const named = (name: string, message = 'x') => Object.assign(new Error(message), { name });
const input = { username: 'jane@example.org', password: 'Truffe2026abc' };

beforeEach(() => {
  cognito.reset();
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  process.env.SERVER_CLIENT_ID = 'serverclient';
});

describe('reauthenticate', () => {
  it('[FR-012] uses ADMIN_USER_PASSWORD_AUTH on the server client and returns tokens', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'a', RefreshToken: 'r' } });
    expect(await reauthenticate(input)).toEqual({
      kind: 'tokens',
      accessToken: 'a',
      refreshToken: 'r',
      viaMfa: false,
    });
    expect(cognito.commandCalls(AdminInitiateAuthCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'eu-west-1_Pool',
      ClientId: 'serverclient',
      AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
      AuthParameters: { USERNAME: 'jane@example.org', PASSWORD: 'Truffe2026abc' },
    });
  });

  it('[FR-012] returns the mfa challenge session when no code is given and does not answer it', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's1' });
    expect(await reauthenticate(input)).toEqual({ kind: 'mfa', session: 's1' });
    expect(cognito.commandCalls(AdminRespondToAuthChallengeCommand)).toHaveLength(0);
  });

  it('[FR-015] answers the SOFTWARE_TOKEN_MFA challenge when a code is given', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's1' });
    cognito
      .on(AdminRespondToAuthChallengeCommand)
      .resolves({ AuthenticationResult: { AccessToken: 'a', RefreshToken: 'r' } });
    const result = await reauthenticate({ ...input, code: '123456' });
    expect(result).toEqual({ kind: 'tokens', accessToken: 'a', refreshToken: 'r', viaMfa: true });
    expect(
      cognito.commandCalls(AdminRespondToAuthChallengeCommand)[0]!.args[0].input,
    ).toMatchObject({
      ClientId: 'serverclient',
      Session: 's1',
      ChallengeResponses: { USERNAME: 'jane@example.org', SOFTWARE_TOKEN_MFA_CODE: '123456' },
    });
  });

  it.each(['NotAuthorizedException', 'UserNotFoundException'])(
    '[FR-012] %s gives InvalidCredentialsError',
    async (name) => {
      cognito.on(AdminInitiateAuthCommand).rejects(named(name));
      await expect(reauthenticate(input)).rejects.toBeInstanceOf(InvalidCredentialsError);
    },
  );

  it('[FR-015] CodeMismatchException on the challenge gives InvalidCredentialsError', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'SOFTWARE_TOKEN_MFA', Session: 's1' });
    cognito.on(AdminRespondToAuthChallengeCommand).rejects(named('CodeMismatchException'));
    await expect(reauthenticate({ ...input, code: '123456' })).rejects.toBeInstanceOf(
      InvalidCredentialsError,
    );
  });

  it('[NFR-011] pre-auth TOO_MANY_ATTEMPTS gives RateLimitedError (429)', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .rejects(
        named(
          'UserLambdaValidationException',
          'PreAuthentication failed with error TOO_MANY_ATTEMPTS.',
        ),
      );
    const err = await reauthenticate(input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect((err as RateLimitedError).statusCode).toBe(429);
  });

  it('[NFR-009] any other challenge is rejected as InvalidCredentialsError', async () => {
    cognito
      .on(AdminInitiateAuthCommand)
      .resolves({ ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 's' });
    await expect(reauthenticate(input)).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it('[NFR-009] unknown Cognito errors are rethrown unchanged', async () => {
    const boom = named('InternalErrorException');
    cognito.on(AdminInitiateAuthCommand).rejects(boom);
    await expect(reauthenticate(input)).rejects.toBe(boom);
  });
});

describe('revoke', () => {
  it('[NFR-009] revokes the refresh token on the server client', async () => {
    cognito.on(RevokeTokenCommand).resolves({});
    await revoke('r');
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input).toEqual({
      ClientId: 'serverclient',
      Token: 'r',
    });
  });

  it('[NFR-009] does nothing without a token', async () => {
    await revoke(undefined);
    expect(cognito.commandCalls(RevokeTokenCommand)).toHaveLength(0);
  });

  it('[NFR-009] is best effort: a revocation failure does not throw', async () => {
    cognito.on(RevokeTokenCommand).rejects(named('InternalErrorException'));
    await expect(revoke('r')).resolves.toBeUndefined();
  });

  it('[NFR-009] refreshTokenOf returns the token of a tokens result only', () => {
    expect(
      refreshTokenOf({ kind: 'tokens', accessToken: 'a', refreshToken: 'r', viaMfa: false }),
    ).toBe('r');
    expect(refreshTokenOf({ kind: 'mfa', session: 's' })).toBeUndefined();
  });
});

describe('clearLockoutAfterReauth', () => {
  const ddb = mockClient(DynamoDBDocumentClient);
  const SUB = 'a0000000-6c1b-4d3e-9f7a-2b1c3d4e5f60';

  beforeEach(() => {
    ddb.reset();
    process.env.MAIN_TABLE_NAME = 'main-table';
  });

  it('[FR-008] decrements the failed-attempt counter by one instead of deleting it', async () => {
    ddb.on(UpdateCommand).resolves({});
    await clearLockoutAfterReauth(SUB, { kind: 'mfa', session: 's' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.UpdateExpression).toBe('SET failedAttempts = failedAttempts - :one');
    expect(input.ConditionExpression).toBe(
      'failedAttempts > :zero AND attribute_not_exists(lockedUntil)',
    );
  });

  it('[FR-008] ignores a failed condition (counter already zero or locked)', async () => {
    ddb.on(UpdateCommand).rejects(named('ConditionalCheckFailedException'));
    await expect(
      clearLockoutAfterReauth(SUB, { kind: 'mfa', session: 's' }),
    ).resolves.toBeUndefined();
  });

  it('[FR-008] does nothing when the result is not an mfa challenge', async () => {
    await clearLockoutAfterReauth(SUB, {
      kind: 'tokens',
      accessToken: 'a',
      refreshToken: 'r',
      viaMfa: false,
    });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});
