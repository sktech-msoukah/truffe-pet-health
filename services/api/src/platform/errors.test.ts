import { describe, expect, it } from 'vitest';
import { ApiErrorSchema, ERROR_CODES, ErrorCode } from '@truffe-pet-health/shared/errors';
import {
  AppError,
  ConflictError,
  ERROR_MESSAGE_KEY,
  ERROR_STATUS,
  ForbiddenError,
  InternalError,
  InvalidCredentialsError,
  MfaAlreadyEnabledError,
  MfaNotEnabledError,
  EmailDeliveryUnavailableError,
  InvalidVerificationCodeError,
  ExportNotReadyError,
  ExportExpiredError,
  AccountStateConflictError,
  StaffMfaRequiredError,
  LimitReachedError,
  AcknowledgementRequiredError,
  ResourceReadOnlyError,
  InvalidCursorError,
  MethodNotAllowedError,
  NotFoundError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  RateLimitedError,
  ServiceUnavailableError,
  TermsAcceptanceRequiredError,
  UnauthorizedError,
  ValidationError,
  isAppError,
  toApiError,
} from './errors.ts';

const SUBCLASSES: [new () => AppError, ErrorCode, number][] = [
  [ValidationError, ErrorCode.VALIDATION_FAILED, 400],
  [UnauthorizedError, ErrorCode.UNAUTHORIZED, 401],
  [ForbiddenError, ErrorCode.FORBIDDEN, 403],
  [NotFoundError, ErrorCode.NOT_FOUND, 404],
  [MethodNotAllowedError, ErrorCode.METHOD_NOT_ALLOWED, 405],
  [ConflictError, ErrorCode.VERSION_CONFLICT, 409],
  [TermsAcceptanceRequiredError, ErrorCode.TERMS_ACCEPTANCE_REQUIRED, 409],
  [RateLimitedError, ErrorCode.RATE_LIMITED, 429],
  [InvalidCursorError, ErrorCode.INVALID_CURSOR, 400],
  [PayloadTooLargeError, ErrorCode.PAYLOAD_TOO_LARGE, 413],
  [UnsupportedMediaTypeError, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 415],
  [ServiceUnavailableError, ErrorCode.SERVICE_UNAVAILABLE, 503],
  [InternalError, ErrorCode.INTERNAL_ERROR, 500],
  [InvalidCredentialsError, ErrorCode.INVALID_CREDENTIALS, 400],
  [MfaNotEnabledError, ErrorCode.MFA_NOT_ENABLED, 409],
  [EmailDeliveryUnavailableError, ErrorCode.EMAIL_DELIVERY_UNAVAILABLE, 503],
  [InvalidVerificationCodeError, ErrorCode.INVALID_VERIFICATION_CODE, 400],
  [ExportNotReadyError, ErrorCode.EXPORT_NOT_READY, 409],
  [ExportExpiredError, ErrorCode.EXPORT_EXPIRED, 410],
  [AccountStateConflictError, ErrorCode.ACCOUNT_STATE_CONFLICT, 409],
  [StaffMfaRequiredError, ErrorCode.STAFF_MFA_REQUIRED, 409],
  [MfaAlreadyEnabledError, ErrorCode.MFA_ALREADY_ENABLED, 409],
  [LimitReachedError, ErrorCode.LIMIT_REACHED, 409],
  [AcknowledgementRequiredError, ErrorCode.ACKNOWLEDGEMENT_REQUIRED, 409],
  [ResourceReadOnlyError, ErrorCode.RESOURCE_READ_ONLY, 409],
];

const httpError = (statusCode: number): Error =>
  Object.assign(new Error('Route does not exist'), { statusCode });

describe('AppError to ApiError mapping', () => {
  it('[PFR-015] maps every ErrorCode to an HTTP error status and an errors.* message key', () => {
    expect(Object.keys(ERROR_STATUS).sort()).toEqual([...ERROR_CODES].sort());
    expect(Object.keys(ERROR_MESSAGE_KEY).sort()).toEqual([...ERROR_CODES].sort());
    for (const code of ERROR_CODES) {
      expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(ERROR_STATUS[code]).toBeLessThan(600);
      expect(ERROR_MESSAGE_KEY[code]).toMatch(/^errors\.[A-Za-z]+$/);
    }
  });

  it('[PFR-015] produces a body valid against ApiErrorSchema for every ErrorCode', () => {
    for (const code of ERROR_CODES) {
      const { statusCode, body } = toApiError(new AppError(code));
      expect(statusCode).toBe(ERROR_STATUS[code]);
      expect(ApiErrorSchema.parse(body)).toEqual({ code, message: ERROR_MESSAGE_KEY[code] });
    }
  });

  it('[PFR-015] has one typed subclass per ErrorCode', () => {
    expect(SUBCLASSES.map(([, code]) => code).sort()).toEqual([...ERROR_CODES].sort());
    for (const [Subclass, code, status] of SUBCLASSES) {
      const err = new Subclass();
      expect(err).toBeInstanceOf(AppError);
      expect(err).toBeInstanceOf(Error);
      expect(isAppError(err)).toBe(true);
      expect(err.name).toBe(Subclass.name);
      expect(err.code).toBe(code);
      expect(err.statusCode).toBe(status);
    }
  });

  it('[PFR-015] keeps PII-free details and a custom message key, and the cause out of the body', () => {
    const cause = new Error('ConditionalCheckFailedException');
    const err = new ConflictError({
      messageKey: 'errors.petVersionConflict',
      details: { currentVersion: 4 },
      cause,
    });
    const { statusCode, body } = toApiError(err);
    expect(statusCode).toBe(409);
    expect(ApiErrorSchema.parse(body)).toEqual({
      code: 'VERSION_CONFLICT',
      message: 'errors.petVersionConflict',
      details: { currentVersion: 4 },
    });
    expect(err.cause).toBe(cause);
    expect(JSON.stringify(body)).not.toContain('ConditionalCheckFailed');
  });

  it('[PFR-015] maps unknown errors to 500 INTERNAL_ERROR without the message or the stack', () => {
    const thrownValues: unknown[] = [
      new Error('secret db detail'),
      'oops',
      null,
      undefined,
      { statusCode: 'x' },
      42,
    ];
    for (const thrown of thrownValues) {
      const { statusCode, body } = toApiError(thrown);
      expect(statusCode).toBe(500);
      expect(body).toEqual({ code: 'INTERNAL_ERROR', message: 'errors.internal' });
      expect(JSON.stringify(body)).not.toMatch(/secret|stack|at /);
    }
  });

  it('[PFR-015] maps middy HTTP errors (statusCode) to the matching code', () => {
    expect(toApiError(httpError(404))).toEqual({
      statusCode: 404,
      body: { code: 'NOT_FOUND', message: 'errors.notFound' },
    });
    expect(toApiError(httpError(405)).body.code).toBe('METHOD_NOT_ALLOWED');
    expect(toApiError(httpError(413)).body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(toApiError(httpError(415))).toEqual({
      statusCode: 400,
      body: { code: 'VALIDATION_FAILED', message: 'errors.validation' },
    });
    expect(toApiError(httpError(502))).toEqual({
      statusCode: 500,
      body: { code: 'INTERNAL_ERROR', message: 'errors.internal' },
    });
  });
});
