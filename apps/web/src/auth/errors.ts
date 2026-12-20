// Auth error mapping [US-003] [FR-007] [FR-008] [CL-17]: Amplify/Cognito errors → i18n keys.
// Keys live in the `errors` namespace (packages/shared/src/i18n/*/errors.json). Messages
// from Cognito are never shown or logged (they can echo account data).
import { type NamespaceMessages } from '@truffe-pet-health/shared/i18n';

/** A key of the `errors` namespace (top-level strings only). */
export type ErrorMessageKey = {
  [K in keyof NamespaceMessages['errors']]: NamespaceMessages['errors'][K] extends string
    ? K
    : never;
}[keyof NamespaceMessages['errors']];

export type AuthErrorCode =
  | 'TOO_MANY_ATTEMPTS'
  | 'INVALID_CREDENTIALS'
  | 'USER_NOT_CONFIRMED'
  | 'CODE_MISMATCH'
  | 'CODE_EXPIRED'
  | 'PASSWORD_POLICY'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'UNKNOWN';

export interface AuthErrorInfo {
  code: AuthErrorCode;
  /** Key in the `errors` namespace. */
  messageKey: ErrorMessageKey;
  /** True when the UI must send the user to the email verification step. */
  needsVerification: boolean;
}

/** Error thrown by the `session.ts` wrappers; carries the mapped, translatable info. */
export class AuthFlowError extends Error {
  readonly code: AuthErrorCode;
  readonly messageKey: ErrorMessageKey;
  readonly needsVerification: boolean;

  constructor(info: AuthErrorInfo) {
    super(info.code);
    this.name = 'AuthFlowError';
    this.code = info.code;
    this.messageKey = info.messageKey;
    this.needsVerification = info.needsVerification;
  }
}

const info = (
  code: AuthErrorCode,
  messageKey: ErrorMessageKey,
  needsVerification = false,
): AuthErrorInfo => ({ code, messageKey, needsVerification });

/** Maps an Amplify error (by `name`) to its i18n key. Unknown errors map to `unknown`. */
export function mapAuthError(error: unknown): AuthErrorInfo {
  if (error instanceof AuthFlowError) {
    return info(error.code, error.messageKey, error.needsVerification);
  }
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    // The pre-auth trigger rejects locked accounts with a Lambda validation error (FR-008).
    // Any other Lambda validation failure (e.g. post-confirmation) is a generic error [m10].
    case 'UserLambdaValidationException':
      return error instanceof Error && error.message.includes('TOO_MANY_ATTEMPTS')
        ? info('TOO_MANY_ATTEMPTS', 'tooManyAttempts')
        : info('UNKNOWN', 'unknown');
    // Same message for a wrong password and an unknown email (no enumeration, FR-007).
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return info('INVALID_CREDENTIALS', 'invalidCredentials');
    case 'UserNotConfirmedException':
      return info('USER_NOT_CONFIRMED', 'userNotConfirmed', true);
    case 'CodeMismatchException':
      return info('CODE_MISMATCH', 'codeMismatch');
    case 'ExpiredCodeException':
      return info('CODE_EXPIRED', 'codeExpired');
    case 'InvalidPasswordException':
      return info('PASSWORD_POLICY', 'unknown');
    case 'LimitExceededException':
    case 'TooManyRequestsException':
    case 'TooManyFailedAttemptsException':
      return info('RATE_LIMITED', 'rateLimited');
    case 'NetworkError':
      return info('NETWORK', 'network');
    default:
      return info('UNKNOWN', 'unknown');
  }
}
