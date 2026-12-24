import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  APP_NAME,
  DEFAULT_SERVICE_NAME,
  LOG_EVENT,
  PII_LOG_KEYS,
  REDACTED,
  createLogger,
  createMetrics,
  createTracer,
  isPiiLogKey,
  logger,
  metrics,
  redactPii,
  tracer,
} from './logger.ts';

interface Capture {
  restore: () => void;
  raw: () => string[];
  lines: () => Record<string, unknown>[];
}

// Powertools writes INFO/DEBUG to stdout and WARN/ERROR to stderr: capture both, in call order.
const captureOutput = (): Capture => {
  const chunks: string[] = [];
  const collect = (chunk: unknown): boolean => {
    chunks.push(String(chunk));
    return true;
  };
  const spies: MockInstance[] = [
    vi.spyOn(process.stdout, 'write').mockImplementation(collect),
    vi.spyOn(process.stderr, 'write').mockImplementation(collect),
  ];
  const raw = (): string[] => [...chunks];
  const lines = (): Record<string, unknown>[] =>
    raw().map((chunk) => JSON.parse(chunk) as Record<string, unknown>);
  return {
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
    raw,
    lines,
  };
};

describe('platform logger', () => {
  let out: Capture;

  beforeEach(() => {
    out = captureOutput();
  });

  afterEach(() => {
    out.restore();
    vi.unstubAllEnvs();
  });

  it('[PFR-015] [NFR-029] uses the service name of POWERTOOLS_SERVICE_NAME and the app/env/version keys', () => {
    createLogger().info('hello');
    expect(out.lines()[0]).toMatchObject({
      level: 'INFO',
      message: 'hello',
      service: 'api-platform',
      app: APP_NAME,
      env: 'dev',
      version: 'local',
    });
  });

  it('[PFR-015] [NFR-029] falls back to the default service name, env and version', () => {
    vi.stubEnv('POWERTOOLS_SERVICE_NAME', undefined);
    vi.stubEnv('APP_ENV', undefined);
    vi.stubEnv('APP_VERSION', undefined);
    createLogger().info('x');
    expect(out.lines()[0]).toMatchObject({
      service: DEFAULT_SERVICE_NAME,
      env: 'local',
      version: 'local',
    });
  });

  it('[PFR-015] [NFR-029] accepts explicit service name, env and version', () => {
    createLogger({ serviceName: 'api-pets', env: 'prod', version: 'abc123' }).info('x');
    expect(out.lines()[0]).toMatchObject({ service: 'api-pets', env: 'prod', version: 'abc123' });
  });

  it('[PFR-015] [NFR-029] carries the correlation id on every log line', () => {
    const log = createLogger();
    log.setCorrelationId('c-1234567890');
    log.info('one');
    log.warn('two');
    expect(out.lines().map((l) => l.correlation_id)).toEqual(['c-1234567890', 'c-1234567890']);
  });

  it('[PFR-015] [NFR-029] redacts PII and token keys at any depth and in any case', () => {
    createLogger().info('request', {
      headers: { Authorization: 'Bearer eyJ.secret', 'User-Agent': 'Mozilla', 'X-Api-Key': 'k' },
      claims: { sub: 'u-1', email: 'jane@example.org', 'cognito:username': 'jane', id_token: 't' },
      requestContext: { http: { sourceIp: '203.0.113.9', method: 'GET' } },
      body: '{"petName":"Truffe"}',
      refreshToken: 'r',
    });
    const raw = out.raw()[0] ?? '';
    for (const secret of [
      'eyJ.secret',
      'Mozilla',
      'jane@example.org',
      '203.0.113.9',
      'Truffe',
      '"jane"',
    ]) {
      expect(raw).not.toContain(secret);
    }
    const line = out.lines()[0] as {
      headers: Record<string, unknown>;
      claims: Record<string, unknown>;
      requestContext: { http: Record<string, unknown> };
      refreshToken: unknown;
    };
    expect(line.headers.Authorization).toBe(REDACTED);
    expect(line.headers['X-Api-Key']).toBe(REDACTED);
    expect(line.claims.sub).toBe('u-1');
    expect(line.claims['cognito:username']).toBe(REDACTED);
    expect(line.claims.id_token).toBe(REDACTED);
    expect(line.refreshToken).toBe(REDACTED);
    expect(line.requestContext.http.method).toBe('GET');
    expect(line.requestContext.http.sourceIp).toBe(REDACTED);
  });

  it('[PFR-015] [NFR-029] keeps error names, messages and error codes readable', () => {
    createLogger().error('failed', { errorCode: 'NOT_FOUND', error: new TypeError('boom') });
    const line = out.lines()[0] as { errorCode: string; error: { name: string; message: string } };
    expect(line.errorCode).toBe('NOT_FOUND');
    expect(line.error.name).toBe('TypeError');
    expect(line.error.message).toBe('boom');
  });

  it('[CL-20] [NFR-014] redacts pet fields', () => {
    createLogger().info('x', {
      confirmName: 'Rex',
      identificationNumber: '250268500123456',
      passport_number: 'P1',
      notes: 'allergic',
      breed: 'Lab',
      colour: 'black',
    });
    const line = out.lines()[0]!;
    for (const k of [
      'confirmName',
      'identificationNumber',
      'passport_number',
      'notes',
      'breed',
      'colour',
    ]) {
      expect(line[k]).toBe(REDACTED);
    }
  });

  it('[PFR-015] [NFR-029] never logs the incoming event and lists the PII keys normalised', () => {
    expect(LOG_EVENT).toBe(false);
    for (const key of PII_LOG_KEYS) expect(key).toMatch(/^[a-z0-9]+$/);
    expect(isPiiLogKey('Set-Cookie')).toBe(true);
    expect(isPiiLogKey('access_token')).toBe(true);
    expect(isPiiLogKey('x-forwarded-for')).toBe(true);
    expect(isPiiLogKey('sub')).toBe(false);
    expect(isPiiLogKey('correlation_id')).toBe(false);
    expect(redactPii('', { a: 1 })).toEqual({ a: 1 });
    expect(redactPii('email', undefined)).toBeUndefined();
  });

  it('[PFR-015] [NFR-029] exposes Logger, Tracer and Metrics singletons', () => {
    expect(logger).toBeDefined();
    expect(tracer).toBeDefined();
    expect(metrics).toBeDefined();
    expect(createTracer('api-pets')).toBeDefined();
    expect(createMetrics('api-pets')).toBeDefined();
  });
});
