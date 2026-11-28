// Platform Lambda (T046) [PLT-04] [PFR-013] [PFR-015]: routing, health, whoami, error model, correlation id.
import { HealthResponseSchema } from '@truffe-pet-health/shared/api/health';
import { WhoAmIResponseSchema } from '@truffe-pet-health/shared/api/whoami';
import { ApiErrorSchema } from '@truffe-pet-health/shared/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEALTH_PATH, WHOAMI_PATH, handler, routes } from './handler.ts';
import { buildHealth } from './health.ts';
import {
  SUB,
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from './middleware/fixtures.test-helpers.ts';
import { captureLogs, type LogCapture } from './middleware/log-capture.test-helpers.ts';
import { buildWhoAmI } from './whoami.ts';

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

describe('platform handler', () => {
  let logs: LogCapture;

  beforeEach(() => {
    logs = captureLogs();
  });

  afterEach(() => {
    logs.restore();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('[PLT-04] [PFR-013] declares exactly the two contract routes', () => {
    expect(routes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /v1/health',
      'GET /v1/platform/whoami',
    ]);
  });

  describe('GET /v1/health', () => {
    it('[PLT-04] [PFR-013] answers 200 without a token, with env and version from the env vars', async () => {
      vi.useFakeTimers({ now: new Date('2026-11-28T10:00:00.000Z') });
      vi.stubEnv('APP_ENV', 'prod');
      vi.stubEnv('APP_VERSION', '7c00e30');
      const event = publicEvent({ path: HEALTH_PATH });
      delete event.headers.authorization;
      const result = asStructured(await handler(event, lambdaContext()));
      expect(result.statusCode).toBe(200);
      expect(HealthResponseSchema.parse(bodyOf(result))).toEqual({
        status: 'ok',
        service: 'truffe-pet-health',
        env: 'prod',
        version: '7c00e30',
        time: '2026-11-28T10:00:00.000Z',
      });
      expect(result.headers).toMatchObject({
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
    });

    it('[PLT-04] [PFR-015] carries the x-correlation-id header (API request id by default)', async () => {
      const result = asStructured(await handler(publicEvent(), lambdaContext()));
      expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
      expect(result.headers['x-correlation-id']).toMatch(CORRELATION_ID_PATTERN);
    });

    it('[PLT-04] [PFR-015] echoes a valid incoming x-correlation-id', async () => {
      const result = asStructured(
        await handler(
          publicEvent({ headers: { 'x-correlation-id': 'smoke-test-0001' } }),
          lambdaContext(),
        ),
      );
      expect(result.headers['x-correlation-id']).toBe('smoke-test-0001');
    });

    it('[PLT-04] [PFR-013] falls back to version "local" when APP_VERSION is empty or absent', () => {
      expect(buildHealth({ env: 'dev', version: '', now: new Date() }).version).toBe('local');
      expect(buildHealth({ env: 'dev', version: undefined, now: new Date() }).version).toBe(
        'local',
      );
    });

    it('[PLT-04] [PFR-013] [PFR-015] a document that breaks the schema is a 500 INTERNAL_ERROR', async () => {
      vi.stubEnv('APP_ENV', 'staging');
      const result = asStructured(await handler(publicEvent(), lambdaContext()));
      expect(result.statusCode).toBe(500);
      expect(ApiErrorSchema.parse(bodyOf(result))).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'errors.internal',
      });
      expect(result.body).not.toContain('staging');
      expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
      expect(logs.lines().some((line) => line.errorCode === 'INTERNAL_ERROR')).toBe(true);
    });
  });

  describe('GET /v1/platform/whoami', () => {
    it('[PLT-04] [PFR-013] [NFR-009] answers 401 UNAUTHORIZED without claims', async () => {
      const result = asStructured(
        await handler(publicEvent({ path: WHOAMI_PATH }), lambdaContext()),
      );
      expect(result.statusCode).toBe(401);
      expect(ApiErrorSchema.parse(bodyOf(result))).toEqual({
        code: 'UNAUTHORIZED',
        message: 'errors.unauthorized',
      });
      expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    });

    it('[PLT-04] [PFR-013] [PFR-015] answers 200 with { sub, groups, tokenUse } for valid access-token claims', async () => {
      const result = asStructured(await handler(jwtEvent(), lambdaContext()));
      expect(result.statusCode).toBe(200);
      expect(WhoAmIResponseSchema.parse(bodyOf(result))).toEqual({
        sub: SUB,
        groups: ['admin', 'support'],
        tokenUse: 'access',
      });
      expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
      expect(result.headers['cache-control']).toBe('no-store');
    });

    it('[PLT-04] [PFR-013] returns no group for a user without groups (contract example)', async () => {
      const claims = accessClaims();
      delete claims['cognito:groups'];
      const result = asStructured(await handler(jwtEvent({ claims }), lambdaContext()));
      expect(bodyOf(result)).toEqual({ sub: SUB, groups: [], tokenUse: 'access' });
    });

    it('[PLT-04] [PFR-015] [NFR-009] rejects ID tokens with 401', async () => {
      const result = asStructured(
        await handler(
          jwtEvent({ claims: accessClaims({ token_use: 'id', email: 'jane.doe@example.org' }) }),
          lambdaContext(),
        ),
      );
      expect(result.statusCode).toBe(401);
      expect(bodyOf(result)).toEqual({ code: 'UNAUTHORIZED', message: 'errors.unauthorized' });
      expect(logs.raw()).not.toContain('jane.doe@example.org');
    });

    it('[PLT-04] [PFR-015] exposes neither the client id nor the token times', () => {
      const body = buildWhoAmI({
        sub: SUB,
        groups: ['rules-editor'],
        tokenUse: 'access',
        clientId: 'client',
        authTime: 1,
        issuedAt: 2,
      });
      expect(body).toEqual({ sub: SUB, groups: ['rules-editor'], tokenUse: 'access' });
    });

    it('[PLT-04] [PFR-015] an off-contract identity is a 500, never an off-contract 200', () => {
      expect(() =>
        buildWhoAmI({
          sub: 'not-a-uuid',
          groups: [],
          tokenUse: 'access',
          clientId: 'c',
          authTime: undefined,
          issuedAt: undefined,
        }),
      ).toThrow(expect.objectContaining({ code: 'INTERNAL_ERROR', statusCode: 500 }));
    });
  });

  describe('routing errors', () => {
    it('[PFR-015] an unknown route gives 404 NOT_FOUND in the error model', async () => {
      const result = asStructured(
        await handler(publicEvent({ path: '/v1/nope' }), lambdaContext()),
      );
      expect(result.statusCode).toBe(404);
      expect(ApiErrorSchema.parse(bodyOf(result))).toEqual({
        code: 'NOT_FOUND',
        message: 'errors.notFound',
      });
      expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    });

    it('[PFR-015] a wrong method on a known path gives 405 METHOD_NOT_ALLOWED', async () => {
      const result = asStructured(
        await handler(publicEvent({ method: 'POST', path: HEALTH_PATH }), lambdaContext()),
      );
      expect(result.statusCode).toBe(405);
      expect(ApiErrorSchema.parse(bodyOf(result))).toMatchObject({ code: 'METHOD_NOT_ALLOWED' });
      expect(result.headers['x-correlation-id']).toBe('JKJaXmPLvHcESHA');
    });

    it('[PFR-015] a wrong method on whoami is 405 even without a token', async () => {
      const result = asStructured(
        await handler(publicEvent({ method: 'DELETE', path: WHOAMI_PATH }), lambdaContext()),
      );
      expect(result.statusCode).toBe(405);
    });
  });
});
