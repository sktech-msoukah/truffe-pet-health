// Typed wrapper of the Cognito Identity Provider client for the identity slice [FR-003] [FR-034].
// Maps the Cognito exceptions the flows care about to domain errors; any other error is rethrown unchanged
// (the central error handler turns it into a 500 without leaking details). No email, password, code or token is logged.
import {
  AdminUpdateUserAttributesCommand,
  AdminUserGlobalSignOutCommand,
  ChangePasswordCommand,
  CognitoIdentityProviderClient,
  ConfirmForgotPasswordCommand,
  ConfirmSignUpCommand,
  ForgotPasswordCommand,
  ResendConfirmationCodeCommand,
  SignUpCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import type { Lang } from '@truffe-pet-health/shared/model/keys';
import {
  InvalidCredentialsError,
  RateLimitedError,
  ValidationError,
} from '../platform/errors.ts';

/** `UsernameExistsException`: the account already exists. Never shown to the client (FR-005 neutral path). */
export class UsernameExistsError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('USERNAME_EXISTS', options);
    this.name = 'UsernameExistsError';
  }
}

export const cognitoClient = new CognitoIdentityProviderClient({});

const errorName = (err: unknown): string | undefined =>
  typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string'
    ? err.name
    : undefined;

/** Maps a Cognito SDK exception to a domain error. Unknown errors are returned as they are. */
export const mapCognitoError = (err: unknown): unknown => {
  switch (errorName(err)) {
    case 'UsernameExistsException':
      return new UsernameExistsError({ cause: err });
    case 'NotAuthorizedException':
      return new InvalidCredentialsError({ cause: err });
    case 'CodeMismatchException':
      return new ValidationError({ details: { reason: 'CODE_MISMATCH' }, cause: err });
    case 'ExpiredCodeException':
      return new ValidationError({ details: { reason: 'CODE_EXPIRED' }, cause: err });
    case 'LimitExceededException':
    case 'TooManyRequestsException':
    case 'TooManyFailedAttemptsException':
      return new RateLimitedError({ cause: err });
    case 'UserLambdaValidationException':
      return new ValidationError({ details: { reason: 'REQUEST_REJECTED' }, cause: err });
    default:
      return err;
  }
};

const call = async <T>(run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    throw mapCognitoError(err);
  }
};

export interface SignUpInput {
  clientId: string;
  email: string;
  password: string;
  language: Lang;
  /** Passed to the pre-sign-up trigger (nonce check, CL-01). */
  clientMetadata?: Record<string, string>;
}

/** Creates the (unconfirmed) account. Returns the new `sub`. */
export const signUp = async (input: SignUpInput): Promise<{ sub: string }> => {
  const out = await call(() =>
    cognitoClient.send(
      new SignUpCommand({
        ClientId: input.clientId,
        Username: input.email,
        Password: input.password,
        UserAttributes: [
          { Name: 'email', Value: input.email },
          { Name: 'locale', Value: input.language },
        ],
        ...(input.clientMetadata ? { ClientMetadata: input.clientMetadata } : {}),
      }),
    ),
  );
  return { sub: out.UserSub ?? '' };
};

export const confirmSignUp = async (clientId: string, email: string, code: string): Promise<void> => {
  await call(() =>
    cognitoClient.send(
      new ConfirmSignUpCommand({ ClientId: clientId, Username: email, ConfirmationCode: code }),
    ),
  );
};

export const resendConfirmationCode = async (clientId: string, email: string): Promise<void> => {
  await call(() =>
    cognitoClient.send(new ResendConfirmationCodeCommand({ ClientId: clientId, Username: email })),
  );
};

export const forgotPassword = async (clientId: string, email: string): Promise<void> => {
  await call(() =>
    cognitoClient.send(new ForgotPasswordCommand({ ClientId: clientId, Username: email })),
  );
};

export const confirmForgotPassword = async (
  clientId: string,
  email: string,
  code: string,
  newPassword: string,
): Promise<void> => {
  await call(() =>
    cognitoClient.send(
      new ConfirmForgotPasswordCommand({
        ClientId: clientId,
        Username: email,
        ConfirmationCode: code,
        Password: newPassword,
      }),
    ),
  );
};

/** Change of password by the signed-in user (wrong current password gives `InvalidCredentialsError`). */
export const changePassword = async (
  accessToken: string,
  previousPassword: string,
  proposedPassword: string,
): Promise<void> => {
  await call(() =>
    cognitoClient.send(
      new ChangePasswordCommand({
        AccessToken: accessToken,
        PreviousPassword: previousPassword,
        ProposedPassword: proposedPassword,
      }),
    ),
  );
};

/** Revokes every refresh token of the user (the pool id comes from the caller or the trigger event). */
export const adminUserGlobalSignOut = async (userPoolId: string, username: string): Promise<void> => {
  await call(() =>
    cognitoClient.send(new AdminUserGlobalSignOutCommand({ UserPoolId: userPoolId, Username: username })),
  );
};

/** Writes the standard `locale` attribute (FR-034: language of Cognito emails). */
export const setCognitoLocale = async (
  userPoolId: string,
  username: string,
  language: Lang,
): Promise<void> => {
  await call(() =>
    cognitoClient.send(
      new AdminUpdateUserAttributesCommand({
        UserPoolId: userPoolId,
        Username: username,
        UserAttributes: [{ Name: 'locale', Value: language }],
      }),
    ),
  );
};
