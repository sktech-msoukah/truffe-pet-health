// Unit tests of buildHealth / getHealth (T048) [PLT-04] [PFR-013] [PFR-015].
import { HealthResponseSchema } from '@truffe-pet-health/shared/api/health';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEALTH_PATH } from './handler.ts';
import { buildHealth, getHealth } from './health.ts';
import {
  asStructured,
  bodyOf,
  lambdaContext,
  publicEvent,
} from './middleware/fixtures.test-helpers.ts';

const NOW = new Date('2026-11-28T10:00:00.000Z');

describe('buildHealth', () => {
  it.each(['dev', 'prod'])(
    '[PLT-04] [PFR-013] builds a schema-valid document for APP_ENV=%s',
    (env) => {
      const body = buildHealth({ env, version: 'abc1234', now: NOW });
      expect(HealthResponseSchema.parse(body)).toEqual({
        status: 'ok',
        service: 'truffe-pet-health',
        env,
        version: 'abc1234',
        time: '2026-11-28T10:00:00.000Z',
      });
    },
  );

  it('[PLT-04] [PFR-013] takes env and version from its input, time from now (ISO 8601)', () => {
    const body = buildHealth({ env: 'dev', version: '7c00e30', now: NOW });
    expect(body.env).toBe('dev');
    expect(body.version).toBe('7c00e30');
    expect(body.time).toBe(NOW.toISOString());
  });

  it('[PLT-04] [PFR-013] an empty or missing version gives "local"', () => {
    expect(buildHealth({ env: 'dev', version: '', now: NOW }).version).toBe('local');
    expect(buildHealth({ env: 'dev', version: undefined, now: NOW }).version).toBe('local');
  });

  it.each([undefined, '', 'staging', 'PROD'])(
    '[PLT-04] [PFR-015] an invalid APP_ENV (%j) throws a 500 INTERNAL_ERROR without leaking the value',
    (env) => {
      let thrown: unknown;
      try {
        buildHealth({ env, version: 'x', now: NOW });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({ code: 'INTERNAL_ERROR', statusCode: 500 });
      if (env) expect(String((thrown as Error).message)).not.toContain(env);
    },
  );
});

describe('getHealth', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('[PLT-04] [PFR-013] reads APP_ENV and APP_VERSION at request time', async () => {
    vi.useFakeTimers({ now: NOW });
    vi.stubEnv('APP_ENV', 'dev');
    vi.stubEnv('APP_VERSION', '');
    const result = asStructured(
      await getHealth(publicEvent({ path: HEALTH_PATH }), lambdaContext()),
    );
    expect(result.statusCode).toBe(200);
    expect(bodyOf(result)).toMatchObject({ env: 'dev', version: 'local' });
  });
});
