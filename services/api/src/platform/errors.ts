// Typed application errors and their mapping to the error model [PFR-015].
// The codes and the body schema come from packages/shared (single source of truth, mirrors
// contracts/openapi.yaml `ErrorCode` / `ApiError`). The error handler middleware (T045) turns any
// thrown value into `toApiError(err)`; the response body never carries a stack trace or an input value.
import { ErrorCode, type ApiError } from '@truffe-pet-health/shared/errors';

export type ErrorDetails = Record<string, unknown>;

/** HTTP status of every error code. A `Record` over `ErrorCode`: a new code without a status fails typecheck. */
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  VERSION_CONFLICT: 409,
  TERMS_ACCEPTANCE_REQUIRED: 409,
  RATE_LIMITED: 429,
  INVALID_CURSOR: 400,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  SERVICE_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
  INVALID_CREDENTIALS: 400,
  MFA_NOT_ENABLED: 409,
  EMAIL_DELIVERY_UNAVAILABLE: 503,
  MFA_ALREADY_ENABLED: 409,
  INVALID_VERIFICATION_CODE: 400,
  EXPORT_NOT_READY: 409,
  EXPORT_EXPIRED: 410,
  ACCOUNT_STATE_CONFLICT: 409,
  STAFF_MFA_REQUIRED: 409,
  LIMIT_REACHED: 409,
  ACKNOWLEDGEMENT_REQUIRED: 409,
  RESOURCE_READ_ONLY: 409,
};

/** Default i18n message key of every error code (resolved by the client, `errors.*`). */
export const ERROR_MESSAGE_KEY: Readonly<Record<ErrorCode, string>> = {
  VALIDATION_FAILED: 'errors.validation',
  UNAUTHORIZED: 'errors.unauthorized',
  FORBIDDEN: 'errors.forbidden',
  NOT_FOUND: 'errors.notFound',
  METHOD_NOT_ALLOWED: 'errors.methodNotAllowed',
  VERSION_CONFLICT: 'errors.versionConflict',
  TERMS_ACCEPTANCE_REQUIRED: 'errors.termsAcceptanceRequired',
  RATE_LIMITED: 'errors.rateLimited',
  INVALID_CURSOR: 'errors.invalidCursor',
  PAYLOAD_TOO_LARGE: 'errors.payloadTooLarge',
  UNSUPPORTED_MEDIA_TYPE: 'errors.unsupportedMediaType',
  SERVICE_UNAVAILABLE: 'errors.serviceUnavailable',
  INTERNAL_ERROR: 'errors.internal',
  INVALID_CREDENTIALS: 'errors.invalidCredentials',
  MFA_NOT_ENABLED: 'errors.mfaNotEnabled',
  EMAIL_DELIVERY_UNAVAILABLE: 'errors.emailDeliveryUnavailable',
  MFA_ALREADY_ENABLED: 'errors.mfaAlreadyEnabled',
  INVALID_VERIFICATION_CODE: 'errors.invalidVerificationCode',
  EXPORT_NOT_READY: 'errors.exportNotReady',
  EXPORT_EXPIRED: 'errors.exportExpired',
  ACCOUNT_STATE_CONFLICT: 'errors.accountStateConflict',
  STAFF_MFA_REQUIRED: 'errors.staffMfaRequired',
  LIMIT_REACHED: 'errors.limitReached',
  ACKNOWLEDGEMENT_REQUIRED: 'errors.acknowledgementRequired',
  RESOURCE_READ_ONLY: 'errors.resourceReadOnly',
};

export interface AppErrorOptions {
  /** i18n message key; defaults to `ERROR_MESSAGE_KEY[code]`. Never user input, never a stack trace. */
  messageKey?: string;
  /** Structured, PII-free details returned to the client (for example Zod issues as `{ path, code }`). */
  details?: ErrorDetails;
  /** Underlying error, kept for the logs only (never serialised into the response). */
  cause?: unknown;
}

/** Base class of every error the API returns on purpose. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly messageKey: string;
  readonly details: ErrorDetails | undefined;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    const messageKey = options.messageKey ?? ERROR_MESSAGE_KEY[code];
    super(messageKey, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.statusCode = ERROR_STATUS[code];
    this.messageKey = messageKey;
    this.details = options.details;
  }

  /** Response body of this error (`ApiError`). */
  toApiError(): ApiError {
    return this.details === undefined
      ? { code: this.code, message: this.messageKey }
      : { code: this.code, message: this.messageKey, details: this.details };
  }
}

export class ValidationError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.VALIDATION_FAILED, options);
  }
}

export class UnauthorizedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.UNAUTHORIZED, options);
  }
}

export class ForbiddenError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.FORBIDDEN, options);
  }
}

/** 415: a body-carrying request whose `Content-Type` is not `application/json` (ASVS R-13). */
export class UnsupportedMediaTypeError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.UNSUPPORTED_MEDIA_TYPE, options);
  }
}

export class NotFoundError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.NOT_FOUND, options);
  }
}

export class MethodNotAllowedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.METHOD_NOT_ALLOWED, options);
  }
}

/** Optimistic-locking conflict (409 `VERSION_CONFLICT`, FR-213). */
export class ConflictError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.VERSION_CONFLICT, options);
  }
}

export class TermsAcceptanceRequiredError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.TERMS_ACCEPTANCE_REQUIRED, options);
  }
}

export class RateLimitedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.RATE_LIMITED, options);
  }
}

export class InvalidCursorError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.INVALID_CURSOR, options);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.PAYLOAD_TOO_LARGE, options);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.SERVICE_UNAVAILABLE, options);
  }
}

export class InternalError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.INTERNAL_ERROR, options);
  }
}

// 001 identity codes [FR-012] [FR-015] [FR-004]
export class InvalidCredentialsError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.INVALID_CREDENTIALS, options);
  }
}

export class MfaNotEnabledError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.MFA_NOT_ENABLED, options);
  }
}

export class MfaAlreadyEnabledError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.MFA_ALREADY_ENABLED, options);
  }
}

export class EmailDeliveryUnavailableError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.EMAIL_DELIVERY_UNAVAILABLE, options);
  }
}

export class InvalidVerificationCodeError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.INVALID_VERIFICATION_CODE, options);
  }
}

export class ExportNotReadyError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.EXPORT_NOT_READY, options);
  }
}

export class ExportExpiredError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.EXPORT_EXPIRED, options);
  }
}

export class AccountStateConflictError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.ACCOUNT_STATE_CONFLICT, options);
  }
}

export class StaffMfaRequiredError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.STAFF_MFA_REQUIRED, options);
  }
}

/** A configured limit is reached (409 `LIMIT_REACHED`, details `{ limit, max }`, 003 CL-03). */
export class LimitReachedError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.LIMIT_REACHED, options);
  }
}

/** The DISC-2 AI processing acknowledgement is missing (409 `ACKNOWLEDGEMENT_REQUIRED`, 007 FR-124). */
export class AcknowledgementRequiredError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.ACKNOWLEDGEMENT_REQUIRED, options);
  }
}

/** Write on a read-only resource (409 `RESOURCE_READ_ONLY`, details `{ reason: 'pet_not_active' }`, 003 CL-11). */
export class ResourceReadOnlyError extends AppError {
  constructor(options: AppErrorOptions = {}) {
    super(ErrorCode.RESOURCE_READ_ONLY, options);
  }
}

/** Error codes for client errors raised by middy itself (`createError(status)`, e.g. http-router 404/405). */
const HTTP_STATUS_CODE: Readonly<Partial<Record<number, ErrorCode>>> = {
  400: ErrorCode.VALIDATION_FAILED,
  401: ErrorCode.UNAUTHORIZED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  405: ErrorCode.METHOD_NOT_ALLOWED,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  415: ErrorCode.VALIDATION_FAILED,
  422: ErrorCode.VALIDATION_FAILED,
  429: ErrorCode.RATE_LIMITED,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};

export const isAppError = (err: unknown): err is AppError => err instanceof AppError;

const httpStatusOf = (err: unknown): number | undefined => {
  if (typeof err !== 'object' || err === null || !('statusCode' in err)) return undefined;
  const { statusCode } = err;
  return typeof statusCode === 'number' ? statusCode : undefined;
};

export interface MappedError {
  statusCode: number;
  body: ApiError;
}

/**
 * Maps any thrown value to a status and an `ApiError` body.
 * - `AppError` → its own code, status, message key and details.
 * - errors carrying a known HTTP `statusCode` (middy `HttpError`) → the matching code, default message, no details.
 * - anything else → 500 `INTERNAL_ERROR` (`errors.internal`): the original message is never exposed.
 */
export const toApiError = (err: unknown): MappedError => {
  if (isAppError(err)) return { statusCode: err.statusCode, body: err.toApiError() };
  const status = httpStatusOf(err);
  const code =
    (status === undefined ? undefined : HTTP_STATUS_CODE[status]) ?? ErrorCode.INTERNAL_ERROR;
  return { statusCode: ERROR_STATUS[code], body: { code, message: ERROR_MESSAGE_KEY[code] } };
};
