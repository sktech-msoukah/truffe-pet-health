import middy from '@middy/core';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { UnsupportedMediaTypeError, ValidationError } from '../errors.ts';
import { jwtEvent, lambdaContext } from './fixtures.test-helpers.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './types.ts';
import {
  assertJsonContentType,
  MAX_VALIDATION_ISSUES,
  parseJsonBody,
  parseRequest,
  toValidationIssues,
  validate,
} from './validate.ts';

const PathSchema = z.strictObject({ petId: z.uuid() });
const QuerySchema = z.strictObject({ limit: z.coerce.number().int().min(1).max(50).optional() });
const BodySchema = z.strictObject({
  name: z.string().min(1).max(40),
  weightKg: z.number().positive(),
});
const schemas = { path: PathSchema, query: QuerySchema, body: BodySchema };

const PET_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const catchError = (fn: () => unknown): ValidationError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ValidationError) return err;
    throw err;
  }
  throw new Error('expected a ValidationError');
};

describe('request validation', () => {
  it('[PFR-015] [NFR-009] returns the parsed path, query and body', () => {
    const input = parseRequest(
      jwtEvent({
        pathParameters: { petId: PET_ID },
        queryStringParameters: { limit: '10' },
        body: JSON.stringify({ name: 'Truffe', weightKg: 4.2 }),
      }),
      schemas,
    );
    expect(input).toEqual({
      path: { petId: PET_ID },
      query: { limit: 10 },
      body: { name: 'Truffe', weightKg: 4.2 },
    });
  });

  it('[PFR-015] decodes a base64 body', () => {
    const body = Buffer.from(JSON.stringify({ name: 'Truffe', weightKg: 1 })).toString('base64');
    expect(parseJsonBody({ body, isBase64Encoded: true })).toEqual({ name: 'Truffe', weightKg: 1 });
    expect(parseJsonBody({ isBase64Encoded: false })).toBeUndefined();
    expect(parseJsonBody({ body: '  ', isBase64Encoded: false })).toBeUndefined();
  });

  it('[PFR-015] [NFR-029] reports every issue as { path, code } prefixed with its location, without input values', () => {
    const secret = 'Jane Doe <jane.doe@example.org>, diabetic';
    const error = catchError(() =>
      parseRequest(
        jwtEvent({
          pathParameters: { petId: 'not-a-uuid' },
          queryStringParameters: { limit: '500' },
          body: JSON.stringify({ name: secret, weightKg: -1, extra: secret }),
        }),
        schemas,
      ),
    );
    const apiError = error.toApiError();
    expect(apiError.code).toBe('VALIDATION_FAILED');
    expect(apiError.message).toBe('errors.validation');
    expect(apiError.details).toEqual({
      issues: [
        { path: ['path', 'petId'], code: 'invalid_format' },
        { path: ['query', 'limit'], code: 'too_big' },
        { path: ['body', 'name'], code: 'too_big' },
        { path: ['body', 'weightKg'], code: 'too_small' },
        { path: ['body'], code: 'unrecognized_keys' },
      ],
    });
    expect(JSON.stringify(apiError)).not.toContain('jane');
    expect(JSON.stringify(apiError)).not.toContain('500');
  });

  it('[PFR-015] [NFR-009] rejects a body that is not JSON with invalid_json', () => {
    const error = catchError(() =>
      parseRequest(jwtEvent({ body: '{"name": "Truffe"' }), { body: BodySchema }),
    );
    expect(error.details).toEqual({ issues: [{ path: ['body'], code: 'invalid_json' }] });
  });

  it('[PFR-015] rejects a missing body when a body schema is set', () => {
    const error = catchError(() => parseRequest(jwtEvent(), { body: BodySchema }));
    expect(error.details).toEqual({ issues: [{ path: ['body'], code: 'invalid_type' }] });
  });

  it('[PFR-015] leaves parts without a schema undefined', () => {
    expect(parseRequest(jwtEvent({ body: '{"a":1}' }), {})).toEqual({
      path: undefined,
      query: undefined,
      body: undefined,
    });
  });

  it('[PFR-015] keeps numeric path segments and caps the number of issues', () => {
    const issues = toValidationIssues('body', [
      { code: 'custom', path: ['items', 3, Symbol.for('s')], message: 'x', input: 'secret' },
    ]);
    expect(issues).toEqual([{ path: ['body', 'items', 3, 'Symbol(s)'], code: 'custom' }]);
    const many = z.strictObject(
      Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, z.string()])),
    );
    const error = catchError(() => parseRequest(jwtEvent({ body: '{}' }), { body: many }));
    expect((error.details?.issues as unknown[]).length).toBe(MAX_VALIDATION_ISSUES);
  });
});

describe('[PFR-015] refine contract codes', () => {
  it('[FR-211] a custom issue carries numeric and short safe params (not code, not free text) on the wire', () => {
    const issues = toValidationIssues('body', [
      {
        code: 'custom',
        path: ['text'],
        message: 'too_big',
        params: {
          code: 'too_big',
          maximum: 2000,
          note: 'user typed this sentence!',
          bad: Infinity,
        },
        input: 'x',
      },
    ]);
    expect(issues).toEqual([
      { path: ['body', 'text'], code: 'too_big', params: { maximum: 2000 } },
    ]);
  });

  it('[FR-059] a custom issue carries its params.code on the wire (one_decimal_max, T043 on dev)', () => {
    const issues = toValidationIssues('body', [
      {
        code: 'custom',
        path: ['kg'],
        message: 'one_decimal_max',
        params: { code: 'one_decimal_max' },
        input: 23.45,
      },
      { code: 'custom', path: ['x'], message: 'x', params: { code: 'Not A Code!' }, input: 1 },
      { code: 'custom', path: ['y'], message: 'y', input: 1 },
    ]);
    expect(issues).toEqual([
      { path: ['body', 'kg'], code: 'one_decimal_max' },
      { path: ['body', 'x'], code: 'custom' },
      { path: ['body', 'y'], code: 'custom' },
    ]);
  });
});

describe('validate middleware', () => {
  it('[PFR-015] stores the validated input on the context before the handler', async () => {
    let seen: PlatformContext | undefined;
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(
      (_: HttpEvent, context: PlatformContext) => {
        seen = context;
        return Promise.resolve({ statusCode: 204 });
      },
    ).use(validate({ path: PathSchema }));
    await handler(jwtEvent({ pathParameters: { petId: PET_ID } }), lambdaContext());
    expect(seen?.input).toEqual({ path: { petId: PET_ID }, query: undefined, body: undefined });
  });

  it('[PFR-015] [NFR-009] does not call the handler when validation fails', async () => {
    let called = false;
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() => {
      called = true;
      return Promise.resolve({ statusCode: 204 });
    }).use(validate({ path: PathSchema }));
    await expect(
      handler(jwtEvent({ pathParameters: { petId: 'x' } }), lambdaContext()),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(called).toBe(false);
  });
});

describe('JSON content type (R-13, CL-27)', () => {
  it('[NFR-009] [R-13] rejects a body sent as text/plain or form data with 415 UNSUPPORTED_MEDIA_TYPE', () => {
    for (const contentType of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'application/jsonx',
    ]) {
      const event = jwtEvent({ body: '{"a":1}', headers: { 'content-type': contentType } });
      expect(() => parseRequest(event, {})).toThrow(UnsupportedMediaTypeError);
    }
    const error = (() => {
      try {
        assertJsonContentType(jwtEvent({ body: '{}', headers: { 'content-type': 'text/plain' } }));
      } catch (err) {
        return err as UnsupportedMediaTypeError;
      }
      throw new Error('expected 415');
    })();
    expect(error.statusCode).toBe(415);
    expect(error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('[NFR-009] [R-13] rejects a body without any content type', () => {
    const event = jwtEvent({ body: '{}' });
    delete event.headers['content-type'];
    expect(() => parseRequest(event, {})).toThrow(UnsupportedMediaTypeError);
  });

  it('[NFR-009] [R-13] accepts application/json with a charset, any case, and a mixed-case header name', () => {
    for (const [name, value] of [
      ['content-type', 'application/json'],
      ['content-type', 'application/json; charset=utf-8'],
      ['Content-Type', 'Application/JSON;charset=UTF-8'],
    ] as const) {
      const event = jwtEvent({ body: '{"a":1}' });
      delete event.headers['content-type'];
      event.headers[name] = value;
      expect(() => assertJsonContentType(event)).not.toThrow();
    }
  });

  it('[NFR-009] [R-13] a request without a body needs no content type (GET, DELETE, bodiless POST)', () => {
    const event = jwtEvent({ method: 'POST' });
    expect(() => parseRequest(event, {})).not.toThrow();
    expect(() => assertJsonContentType(jwtEvent({ body: '', headers: {} }))).not.toThrow();
  });

  it('[NFR-009] [R-13] the 415 comes before any validation issue and never echoes the input', async () => {
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() =>
      Promise.resolve({ statusCode: 204 }),
    ).use(validate({ body: BodySchema }));
    const event = jwtEvent({ body: 'secret-value', headers: { 'content-type': 'text/plain' } });
    const error = await handler(event, lambdaContext()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(UnsupportedMediaTypeError);
    expect(JSON.stringify((error as UnsupportedMediaTypeError).toApiError())).not.toContain(
      'secret-value',
    );
  });
});
