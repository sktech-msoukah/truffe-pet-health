import middy from '@middy/core';
import { ApiErrorSchema } from '@truffe-pet-health/shared/errors';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictError, ValidationError } from '../errors.ts';
import { createLogger } from '../logger.ts';
import { errorHandler } from './error-handler.ts';
import { asStructured, bodyOf, lambdaContext, publicEvent } from './fixtures.test-helpers.ts';
import { captureLogs, type LogCapture } from './log-capture.test-helpers.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './types.ts';

// Shape of a middy HttpError (`createError(status)` of @middy/util, used by http-router).
const createError = (statusCode: number, message: string): Error =>
  Object.assign(new Error(message), { statusCode, expose: true });

describe('errorHandler middleware', () => {
  let logs: LogCapture;

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  const failingWith = (error: unknown) => {
    const context = lambdaContext();
    context.correlationId = 'corr-id-0001';
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() =>
      Promise.reject(error as Error),
    ).use(errorHandler({ logger: createLogger() }));
    return handler(publicEvent(), context);
  };

  it('[PLT-04] [PFR-015] [NFR-029] maps an unknown error to 500 INTERNAL_ERROR without stack or message', async () => {
    const result = asStructured(await failingWith(new Error('DynamoDB said: secret table detail')));
    expect(result.statusCode).toBe(500);
    expect(bodyOf(result)).toEqual({ code: 'INTERNAL_ERROR', message: 'errors.internal' });
    expect(result.body).not.toContain('secret table detail');
    expect(result.body).not.toContain('at ');
    expect(result.headers).toMatchObject({
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-correlation-id': 'corr-id-0001',
    });
  });

  it('[PFR-015] [NFR-029] logs 5xx failures at error level with errorCode and the error', async () => {
    await failingWith(new Error('boom'));
    const [line] = logs.lines();
    expect(line).toMatchObject({
      level: 'ERROR',
      message: 'Request failed',
      errorCode: 'INTERNAL_ERROR',
      statusCode: 500,
    });
    expect(line?.error).toMatchObject({ name: 'Error', message: 'boom' });
  });

  it('[CL-20] [NFR-014] a 5xx caused by a condition failure logs neither the item name nor notes', async () => {
    const item = { name: 'Rex-secret-name', notes: 'secret-notes allergic' };
    const failed = Object.assign(new Error('The conditional request failed'), {
      name: 'ConditionalCheckFailedException',
      Item: item,
    });
    const cancelled = Object.assign(new Error('Transaction cancelled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'ConditionalCheckFailed', Item: item }, { Code: 'None' }],
      cause: failed,
    });
    const wrapped = new Error('unavailable', { cause: cancelled });
    const result = asStructured(await failingWith(wrapped));
    expect(result.statusCode).toBe(500);
    const text = JSON.stringify(logs.lines());
    expect(text).not.toContain('Rex-secret-name');
    expect(text).not.toContain('secret-notes');
    expect(text).toContain('ConditionalCheckFailed');
  });

  it('[PFR-015] maps typed errors to their code, status and details', async () => {
    const validation = asStructured(
      await failingWith(
        new ValidationError({ details: { issues: [{ path: ['body', 'name'], code: 'too_big' }] } }),
      ),
    );
    expect(validation.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(bodyOf(validation))).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'errors.validation',
      details: { issues: [{ path: ['body', 'name'], code: 'too_big' }] },
    });
    const conflict = asStructured(await failingWith(new ConflictError()));
    expect(conflict.statusCode).toBe(409);
    expect(bodyOf(conflict)).toEqual({
      code: 'VERSION_CONFLICT',
      message: 'errors.versionConflict',
    });
  });

  it('[PFR-015] [NFR-029] logs 4xx at info level with errorCode only (no error object)', async () => {
    await failingWith(new ConflictError({ cause: new Error('internal detail') }));
    const [line] = logs.lines();
    expect(line).toMatchObject({
      level: 'INFO',
      message: 'Request rejected',
      errorCode: 'VERSION_CONFLICT',
      statusCode: 409,
    });
    expect(line).not.toHaveProperty('error');
    expect(logs.raw()).not.toContain('internal detail');
  });

  it('[PFR-015] maps middy HttpErrors (http-router 404/405) to the error model', async () => {
    const notFound = asStructured(await failingWith(createError(404, 'Route does not exist')));
    expect(notFound.statusCode).toBe(404);
    expect(bodyOf(notFound)).toEqual({ code: 'NOT_FOUND', message: 'errors.notFound' });
    const notAllowed = asStructured(await failingWith(createError(405, 'Method not allowed')));
    expect(bodyOf(notAllowed)).toEqual({
      code: 'METHOD_NOT_ALLOWED',
      message: 'errors.methodNotAllowed',
    });
  });

  it('[PFR-015] maps a thrown non-Error value to 500', async () => {
    const result = asStructured(await failingWith('just a string'));
    expect(result.statusCode).toBe(500);
  });

  it('[PFR-015] keeps a response already set by a later onError middleware', async () => {
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() =>
      Promise.reject(new Error('x')),
    )
      .use(errorHandler({ logger: createLogger() }))
      .use({
        onError: (request) => {
          request.response = { statusCode: 418 };
        },
      });
    const result = asStructured(await handler(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(418);
    expect(logs.lines()).toHaveLength(0);
  });
});
