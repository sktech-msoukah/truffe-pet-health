import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import httpRouterHandler from '@middy/http-router';
import { ApiErrorSchema } from '@truffe-pet-health/shared/errors';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundError } from '../errors.ts';
import { ok } from '../http.ts';
import { createLogger } from '../logger.ts';
import {
  BEARER,
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from './fixtures.test-helpers.ts';
import { httpHandler, route, withPlatform } from './index.ts';
import { captureLogs, type LogCapture } from './log-capture.test-helpers.ts';

const PET_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('httpHandler composition', () => {
  let logs: LogCapture;

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  it('[PLT-04] [PFR-015] [NFR-009] passes typed auth and validated input to the handler', async () => {
    const handler = httpHandler(
      {
        logger: createLogger(),
        schemas: {
          path: z.strictObject({ petId: z.uuid() }),
          body: z.strictObject({ name: z.string() }),
        },
      },
      ({ auth, path, body, query, correlationId }) =>
        ok({ sub: auth.sub, groups: auth.groups, path, body, query, correlationId }),
    );
    const result = asStructured(
      await handler(
        jwtEvent({ method: 'POST', pathParameters: { petId: PET_ID }, body: '{"name":"Truffe"}' }),
        lambdaContext(),
      ),
    );
    expect(result.statusCode).toBe(200);
    expect(result.headers).toMatchObject({
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-correlation-id': 'JKJaXmPLvHcESHA',
    });
    expect(bodyOf(result)).toEqual({
      sub: SUB,
      groups: ['admin', 'support'],
      path: { petId: PET_ID },
      body: { name: 'Truffe' },
      correlationId: 'JKJaXmPLvHcESHA',
    });
  });

  it('[PLT-04] [PFR-015] [NFR-009] answers 401 UNAUTHORIZED before validation when claims are missing', async () => {
    let called = false;
    const handler = httpHandler(
      { logger: createLogger(), schemas: { body: z.strictObject({ name: z.string() }) } },
      () => {
        called = true;
        return ok({});
      },
    );
    const result = asStructured(await handler(publicEvent({ body: 'not json' }), lambdaContext()));
    expect(result.statusCode).toBe(401);
    expect(bodyOf(result)).toEqual({ code: 'UNAUTHORIZED', message: 'errors.unauthorized' });
    expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    expect(called).toBe(false);
  });

  it('[PLT-04] [PFR-015] [NFR-029] answers 400 VALIDATION_FAILED with { path, code } only', async () => {
    const handler = httpHandler(
      { logger: createLogger(), schemas: { body: z.strictObject({ email: z.email() }) } },
      () => ok({}),
    );
    const result = asStructured(
      await handler(
        jwtEvent({ method: 'POST', body: '{"email":"jane.doe-at-example.org"}' }),
        lambdaContext(),
      ),
    );
    expect(result.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(bodyOf(result))).toEqual({
      code: 'VALIDATION_FAILED',
      message: 'errors.validation',
      details: { issues: [{ path: ['body', 'email'], code: 'invalid_format' }] },
    });
    expect(result.body).not.toContain('jane');
    expect(logs.raw()).not.toContain('jane');
  });

  it('[PLT-04] [PFR-015] [NFR-029] handler error: error model without stack, log line with the correlation id', async () => {
    const handler = httpHandler({ logger: createLogger() }, () => {
      throw new TypeError('Cannot read properties of undefined (reading "pk")');
    });
    const result = asStructured(
      await handler(
        jwtEvent({ headers: { 'x-correlation-id': 'smoke-test-0001' } }),
        lambdaContext(),
      ),
    );
    expect(result.statusCode).toBe(500);
    expect(bodyOf(result)).toEqual({ code: 'INTERNAL_ERROR', message: 'errors.internal' });
    expect(result.headers['x-correlation-id']).toBe('smoke-test-0001');
    const errorLine = logs.lines().find((line) => line.level === 'ERROR');
    expect(errorLine).toMatchObject({
      correlation_id: 'smoke-test-0001',
      errorCode: 'INTERNAL_ERROR',
      function_name: 'truffe-pet-health-dev-api-platform',
    });
  });

  it('[PFR-015] [NFR-029] never logs the event, the authorization header nor claims', async () => {
    const logger = createLogger();
    const handler = httpHandler({ logger }, () => {
      logger.info('handled');
      throw new NotFoundError();
    });
    await handler(jwtEvent(), lambdaContext());
    const raw = logs.raw();
    expect(raw).toContain('handled');
    expect(raw).not.toContain(BEARER);
    expect(raw).not.toContain('eyJ');
    expect(raw).not.toContain('jane.doe@example.org');
    expect(raw).not.toContain('203.0.113.7');
    expect(raw).not.toContain(SUB);
  });

  it('[PLT-04] [PFR-015] [NFR-029] 400 and 401 responses echo the correlation id; every log line carries it and no authorization key', async () => {
    const logger = createLogger();
    const handler = httpHandler(
      { logger, schemas: { body: z.strictObject({ name: z.string() }) } },
      () => ok({}),
    );
    const headers = { 'x-correlation-id': 'gap-check-0001' };
    const invalid = asStructured(
      await handler(jwtEvent({ method: 'POST', body: '{"name":1}', headers }), lambdaContext()),
    );
    const claims = { ...accessClaims(), token_use: 'id' };
    const unauthorized = asStructured(
      await handler(jwtEvent({ claims, headers }), lambdaContext()),
    );
    expect(invalid.statusCode).toBe(400);
    expect(unauthorized.statusCode).toBe(401);
    expect(invalid.headers['x-correlation-id']).toBe('gap-check-0001');
    expect(unauthorized.headers['x-correlation-id']).toBe('gap-check-0001');
    const lines = logs.lines();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line.correlation_id).toBe('gap-check-0001');
    expect(logs.raw().toLowerCase()).not.toContain('authorization');
  });

  it('[PFR-015] [NFR-029] does not leak the correlation id into the next invocation', async () => {
    const logger = createLogger();
    const handler = httpHandler({ logger }, () => ok({}));
    await handler(
      jwtEvent({ headers: { 'x-correlation-id': 'first-call-0001' } }),
      lambdaContext(),
    );
    expect(logger.getCorrelationId()).toBeUndefined();
  });

  it('[PLT-04] [PFR-013] public routes get no auth context and need no claims', async () => {
    const handler = httpHandler({ logger: createLogger(), public: true }, ({ auth }) =>
      ok({ hasAuth: auth !== undefined }),
    );
    const result = asStructured(await handler(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(200);
    expect(bodyOf(result)).toEqual({ hasAuth: false });
  });

  it('[PFR-015] works with the default platform logger', async () => {
    const handler = httpHandler({ public: true }, () => ok({ ok: true }));
    const result = asStructured(await handler(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(200);
  });
});

describe('withPlatform + route (http-router)', () => {
  let logs: LogCapture;

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
  });

  const router = withPlatform(
    httpRouterHandler<APIGatewayProxyEventV2, APIGatewayProxyResultV2>([
      {
        method: 'GET',
        path: '/v1/health',
        handler: route({ public: true }, () => ok({ status: 'ok' })),
      },
      {
        method: 'GET',
        path: '/v1/platform/whoami',
        handler: route({}, ({ auth }) =>
          ok({ sub: auth.sub, groups: auth.groups, tokenUse: auth.tokenUse }),
        ),
      },
    ]),
    { logger: createLogger() },
  );

  it('[PLT-04] [PFR-013] [PFR-015] routes a public request without claims', async () => {
    const result = asStructured(await router(publicEvent(), lambdaContext()));
    expect(result.statusCode).toBe(200);
    expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
  });

  it('[PLT-04] [PFR-015] routes a protected request with the typed auth context', async () => {
    const result = asStructured(
      await router(
        jwtEvent({ claims: accessClaims({ 'cognito:groups': ['rules-editor'] }) }),
        lambdaContext(),
      ),
    );
    expect(bodyOf(result)).toEqual({ sub: SUB, groups: ['rules-editor'], tokenUse: 'access' });
  });

  it('[PLT-04] [PFR-015] [NFR-009] a protected route without claims gives 401', async () => {
    const event = publicEvent({ path: '/v1/platform/whoami' });
    const result = asStructured(await router(event, lambdaContext()));
    expect(result.statusCode).toBe(401);
    expect(bodyOf(result)).toEqual({ code: 'UNAUTHORIZED', message: 'errors.unauthorized' });
  });

  it('[PFR-015] an unknown route gives 404 NOT_FOUND in the error model', async () => {
    const result = asStructured(await router(publicEvent({ path: '/v1/nope' }), lambdaContext()));
    expect(result.statusCode).toBe(404);
    expect(bodyOf(result)).toEqual({ code: 'NOT_FOUND', message: 'errors.notFound' });
    expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    expect(logs.lines().some((line) => line.errorCode === 'NOT_FOUND')).toBe(true);
  });
});

describe('public cache policy (CR-08, security I-1)', () => {
  const cached = (value: string) => ({
    statusCode: 200,
    body: '{}',
    headers: { 'cache-control': value },
  });
  const run = async (publicRoute: boolean, value: string) => {
    const handler = httpHandler(
      { logger: createLogger(), ...(publicRoute ? { public: true as const } : {}) },
      () => cached(value),
    );
    const event = publicRoute ? publicEvent() : jwtEvent();
    return asStructured(await handler(event, lambdaContext()));
  };

  it('[NFR-013] a route declared public keeps public, max-age=N up to 3600', async () => {
    expect((await run(true, 'public, max-age=300')).headers['cache-control']).toBe(
      'public, max-age=300',
    );
    expect((await run(true, 'public, max-age=3600')).headers['cache-control']).toBe(
      'public, max-age=3600',
    );
  });

  it('[NFR-013] a public route cannot exceed one hour or use another policy', async () => {
    for (const value of [
      'public, max-age=3601',
      'public, max-age=99999',
      'public, max-age=300, immutable',
      'public',
    ]) {
      expect((await run(true, value)).headers['cache-control']).toBe('no-store');
    }
  });

  it('[NFR-013] an authenticated route that sets public, max-age=300 gets no-store', async () => {
    expect((await run(false, 'public, max-age=300')).headers['cache-control']).toBe('no-store');
  });

  it('[NFR-013] over the code base only the public rules route sets a public cache-control', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts') && !/\.test(-helpers)?\.ts$/.test(entry.name)) {
          if (readFileSync(full, 'utf8').includes('public, max-age')) {
            found.push(relative(root, full).split(sep).join('/'));
          }
        }
      }
    };
    walk(root);
    // the platform helper documents the policy; the public rules route is the one setter, and it is `public: true`
    expect(found.sort()).toEqual(['platform/http.ts', 'rules/routes/public.ts']);
    expect(readFileSync(join(root, 'rules/routes/public.ts'), 'utf8')).toMatch(/public: true/);
  });
});
