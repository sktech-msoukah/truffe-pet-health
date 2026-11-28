import middy from '@middy/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../logger.ts';
import {
  CORRELATION_ID_PATTERN,
  correlationId,
  decorateResponse,
  isValidCorrelationId,
  readHeader,
  resolveCorrelationId,
} from './correlation-id.ts';
import {
  AWS_REQUEST_ID,
  asStructured,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from './fixtures.test-helpers.ts';
import { captureLogs, type LogCapture } from './log-capture.test-helpers.ts';
import type { HttpEvent, HttpResult, PlatformContext } from './types.ts';

describe('correlation id rules', () => {
  it('[PFR-015] [NFR-029] echoes a valid incoming x-correlation-id', () => {
    const resolved = resolveCorrelationId(
      publicEvent({ headers: { 'x-correlation-id': 'abc_DEF-12345' } }),
    );
    expect(resolved).toEqual({ correlationId: 'abc_DEF-12345', source: 'header', rejected: false });
  });

  it('[PFR-015] reads the header case-insensitively', () => {
    expect(readHeader({ 'X-Correlation-Id': 'abcdefgh' }, 'x-correlation-id')).toBe('abcdefgh');
    expect(readHeader(undefined, 'x-correlation-id')).toBeUndefined();
  });

  it.each([
    ['too short', 'abc1234'],
    ['too long', 'a'.repeat(65)],
    ['forbidden characters', 'abc def\r\nx-injected: 1'],
    ['empty', ''],
  ])(
    '[PFR-015] [NFR-029] rejects a malformed incoming id (%s) and falls back to the request id',
    (_, value) => {
      const resolved = resolveCorrelationId(
        publicEvent({ headers: { 'x-correlation-id': value } }),
      );
      expect(resolved.rejected).toBe(true);
      expect(resolved.source).toBe('requestId');
      expect(resolved.correlationId).toBe('JKJaXmPLvHcESHA');
    },
  );

  it('[PFR-015] uses the API request id, stripped to the contract alphabet, when no header is sent', () => {
    const resolved = resolveCorrelationId(publicEvent());
    expect(resolved).toEqual({
      correlationId: 'JKJaXmPLvHcESHA',
      source: 'requestId',
      rejected: false,
    });
    expect(CORRELATION_ID_PATTERN.test(resolved.correlationId)).toBe(true);
  });

  it('[PFR-015] falls back to the Lambda request id, then to a generated UUID', () => {
    expect(resolveCorrelationId({ headers: {} }, { awsRequestId: AWS_REQUEST_ID })).toEqual({
      correlationId: AWS_REQUEST_ID,
      source: 'awsRequestId',
      rejected: false,
    });
    const generated = resolveCorrelationId({ requestContext: { requestId: '==' } });
    expect(generated.source).toBe('generated');
    expect(isValidCorrelationId(generated.correlationId)).toBe(true);
  });

  it('[PFR-015] decorateResponse adds the standard headers and wraps non-structured results', () => {
    expect(decorateResponse(undefined, 'abcdefgh')).toBeUndefined();
    const wrapped = asStructured(
      decorateResponse({ status: 'ok' } as unknown as HttpResult, 'abcdefgh'),
    );
    expect(wrapped.statusCode).toBe(200);
    expect(wrapped.body).toBe('{"status":"ok"}');
    expect(wrapped.headers).toMatchObject({
      'x-correlation-id': 'abcdefgh',
      'cache-control': 'no-store',
    });
  });
});

describe('correlationId middleware', () => {
  let logs: LogCapture;

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  const build = (fn: (event: HttpEvent, context: PlatformContext) => Promise<HttpResult>) => {
    const logger = createLogger();
    return {
      logger,
      handler: middy<HttpEvent, HttpResult, Error, PlatformContext>(fn).use(
        correlationId({ logger }),
      ),
    };
  };

  it('[PFR-015] [NFR-029] stores the id on the context, the logger and the response header', async () => {
    const { logger, handler } = build((_, context) => {
      logger.info('inside');
      expect(context.correlationId).toBe('client-id-0001');
      return Promise.resolve({ statusCode: 200, body: '{}' });
    });
    const result = asStructured(
      await handler(
        jwtEvent({ headers: { 'x-correlation-id': 'client-id-0001' } }),
        lambdaContext(),
      ),
    );
    expect(result.headers['x-correlation-id']).toBe('client-id-0001');
    expect(logs.lines()[0]).toMatchObject({ message: 'inside', correlation_id: 'client-id-0001' });
  });

  it('[PFR-015] [NFR-029] never reflects nor logs a malformed incoming id', async () => {
    const { handler } = build(() => Promise.resolve({ statusCode: 204 }));
    const result = asStructured(
      await handler(jwtEvent({ headers: { 'x-correlation-id': 'evil<script>' } }), lambdaContext()),
    );
    expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    expect(logs.raw()).not.toContain('evil<script>');
  });

  it('[PFR-015] adds the header to an error response set by a later onError middleware', async () => {
    const logger = createLogger();
    const handler = middy<HttpEvent, HttpResult, Error, PlatformContext>(() =>
      Promise.reject(new Error('boom')),
    )
      .use(correlationId({ logger }))
      .use({
        onError: (request) => {
          request.response = { statusCode: 500, body: '{}' };
        },
      });
    const result = asStructured(await handler(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(500);
    expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
  });
});
