import { describe, expect, it } from 'vitest';
import {
  API_ERROR_MESSAGE_MAX_LENGTH,
  ApiErrorSchema,
  ERROR_CODES,
  ErrorCode,
  GatewayErrorSchema,
} from './errors.ts';
import * as shared from './index.ts';

describe('error model', () => {
  it('[PFR-015] [PFR-021] [CL-25] lists the error codes of the contract in order (001 + 5 codes of 002 + 2 of 003)', () => {
    expect(ERROR_CODES).toEqual([
      'VALIDATION_FAILED',
      'UNAUTHORIZED',
      'FORBIDDEN',
      'NOT_FOUND',
      'METHOD_NOT_ALLOWED',
      'VERSION_CONFLICT',
      'TERMS_ACCEPTANCE_REQUIRED',
      'RATE_LIMITED',
      'INVALID_CURSOR',
      'PAYLOAD_TOO_LARGE',
      'UNSUPPORTED_MEDIA_TYPE',
      'SERVICE_UNAVAILABLE',
      'INTERNAL_ERROR',
      'INVALID_CREDENTIALS',
      'MFA_NOT_ENABLED',
      'EMAIL_DELIVERY_UNAVAILABLE',
      'MFA_ALREADY_ENABLED',
      'INVALID_VERIFICATION_CODE',
      'EXPORT_NOT_READY',
      'EXPORT_EXPIRED',
      'ACCOUNT_STATE_CONFLICT',
      'STAFF_MFA_REQUIRED',
      'LIMIT_REACHED',
      'RESOURCE_READ_ONLY',
      'ACKNOWLEDGEMENT_REQUIRED',
    ]);
    for (const [key, value] of Object.entries(ErrorCode)) expect(key).toBe(value);
  });

  it('[PFR-015] accepts { code, message } and { code, message, details }', () => {
    expect(ApiErrorSchema.parse({ code: 'NOT_FOUND', message: 'errors.notFound' })).toEqual({
      code: 'NOT_FOUND',
      message: 'errors.notFound',
    });
    const withDetails = {
      code: ErrorCode.VALIDATION_FAILED,
      message: 'errors.validation',
      details: { issues: [{ path: ['body', 'name'], code: 'too_small' }] },
    };
    expect(ApiErrorSchema.parse(withDetails)).toEqual(withDetails);
  });

  it('[PFR-015] rejects unknown codes, extra keys, missing message and over-long messages', () => {
    expect(ApiErrorSchema.safeParse({ code: 'BOOM', message: 'x' }).success).toBe(false);
    expect(
      ApiErrorSchema.safeParse({ code: 'INTERNAL_ERROR', message: 'x', stack: 'at ...' }).success,
    ).toBe(false);
    expect(ApiErrorSchema.safeParse({ code: 'INTERNAL_ERROR' }).success).toBe(false);
    expect(
      ApiErrorSchema.safeParse({
        code: 'INTERNAL_ERROR',
        message: 'x'.repeat(API_ERROR_MESSAGE_MAX_LENGTH + 1),
      }).success,
    ).toBe(false);
    expect(
      ApiErrorSchema.safeParse({ code: 'INTERNAL_ERROR', message: 'x', details: 'text' }).success,
    ).toBe(false);
  });

  it('[FR-008] [FR-015] accepts the 001 error codes in the application error model', () => {
    for (const code of [
      'INVALID_CREDENTIALS',
      'MFA_NOT_ENABLED',
      'EMAIL_DELIVERY_UNAVAILABLE',
      'MFA_ALREADY_ENABLED',
      'INVALID_VERIFICATION_CODE',
      'EXPORT_NOT_READY',
      'EXPORT_EXPIRED',
      'ACCOUNT_STATE_CONFLICT',
      'STAFF_MFA_REQUIRED',
    ]) {
      expect(ApiErrorSchema.safeParse({ code, message: 'errors.x' }).success).toBe(true);
    }
  });

  it('[PFR-015] parses the API Gateway error body', () => {
    expect(GatewayErrorSchema.parse({ message: 'Unauthorized' })).toEqual({
      message: 'Unauthorized',
    });
  });

  it('[PFR-021] re-exports the key model and the error model from the package root', () => {
    expect(shared.ApiErrorSchema).toBe(ApiErrorSchema);
    expect(shared.ATTR.PK).toBe('PK');
    expect(typeof shared.KeyFormatError).toBe('function');
  });
});
