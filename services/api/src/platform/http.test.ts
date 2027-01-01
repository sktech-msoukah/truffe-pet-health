import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiErrorSchema } from '@truffe-pet-health/shared/errors';
import { COVERAGE_CACHE_CONTROL } from '../travel/routes/coverage.ts';
import { NotFoundError } from './errors.ts';
import {
  CORRELATION_ID_HEADER,
  baseHeaders,
  created,
  errorResponse,
  fromError,
  json,
  noContent,
  ok,
  okValidated,
  parseResponseBody,
  PRIVATE_CACHE_CONTROL_PATTERN,
  PUBLIC_CACHE_MAX_SECONDS,
  withStandardHeaders,
} from './http.ts';

const CID = 'c-1234567890';

describe('http helpers', () => {
  it('[PFR-015] [NFR-029] sets content-type JSON, cache-control no-store and the correlation id', () => {
    const res = ok({ status: 'ok' }, { correlationId: CID });
    expect(res.statusCode).toBe(200);
    expect(res.headers).toEqual({
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      [CORRELATION_ID_HEADER]: CID,
    });
    expect(JSON.parse(res.body ?? '')).toEqual({ status: 'ok' });
  });

  it('[PFR-015] omits x-correlation-id when none is known', () => {
    expect(baseHeaders()).toEqual({
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(baseHeaders('')).not.toHaveProperty(CORRELATION_ID_HEADER);
  });

  it('[PFR-015] keeps extra headers lower-cased but never lets them override the standard ones', () => {
    const res = json(
      200,
      {},
      { correlationId: CID, headers: { ETag: '"v3"', 'Cache-Control': 'max-age=60' } },
    );
    expect(res.headers).toMatchObject({ etag: '"v3"', 'cache-control': 'no-store' });
  });

  it('[PFR-015] builds 201 and 204 responses', () => {
    expect(created({ id: 'p1' }).statusCode).toBe(201);
    const empty = noContent({ correlationId: CID });
    expect(empty.statusCode).toBe(204);
    expect(empty.body).toBeUndefined();
    expect(empty.headers['cache-control']).toBe('no-store');
  });

  it('[PFR-015] [NFR-029] returns error bodies valid against ApiErrorSchema with the standard headers', () => {
    const res = fromError(new NotFoundError(), { correlationId: CID });
    expect(res.statusCode).toBe(404);
    expect(res.headers[CORRELATION_ID_HEADER]).toBe(CID);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(ApiErrorSchema.parse(JSON.parse(res.body ?? ''))).toEqual({
      code: 'NOT_FOUND',
      message: 'errors.notFound',
    });
    const internal = fromError(new Error('boom'));
    expect(internal.statusCode).toBe(500);
    expect(internal.body).not.toContain('boom');
    expect(
      errorResponse(429, { code: 'RATE_LIMITED', message: 'errors.rateLimited' }).statusCode,
    ).toBe(429);
  });

  it('[PFR-015] [NFR-029] adds the standard headers to a handler response', () => {
    const res = withStandardHeaders(
      { statusCode: 200, body: '{}', headers: { ETag: '"v1"', 'Cache-Control': 'public' } },
      CID,
    );
    expect(res.headers).toEqual({
      etag: '"v1"',
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      [CORRELATION_ID_HEADER]: CID,
    });
    expect(withStandardHeaders({}).statusCode).toBe(200);
  });

  it('[NFR-029] [S-2] sends x-content-type-options nosniff on JSON, error and PDF responses', () => {
    expect(ok({}).headers['x-content-type-options']).toBe('nosniff');
    expect(fromError(new NotFoundError()).headers['x-content-type-options']).toBe('nosniff');
    const pdf = withStandardHeaders(
      {
        statusCode: 200,
        body: 'JVBERi0=',
        isBase64Encoded: true,
        headers: { 'Content-Type': 'application/pdf' },
      },
      CID,
    );
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['x-content-type-options']).toBe('nosniff');
  });

  it('[FR-168] keeps a public, time-limited cache-control a route sets, and nothing looser', () => {
    const kept = withStandardHeaders(
      { statusCode: 200, body: '{}', headers: { 'Cache-Control': 'public, max-age=300' } },
      CID,
      { publicRoute: true },
    );
    expect(kept.headers['cache-control']).toBe('public, max-age=300');
    for (const value of ['public', 'public, max-age=300, immutable', 'max-age=300', 'private']) {
      const res = withStandardHeaders(
        { statusCode: 200, headers: { 'cache-control': value } },
        CID,
        { publicRoute: true },
      );
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('[NFR-013] public cache is refused off a public route and above one hour', () => {
    const res = (value: string, publicRoute?: boolean) =>
      withStandardHeaders(
        { statusCode: 200, headers: { 'cache-control': value } },
        CID,
        publicRoute === undefined ? {} : { publicRoute },
      ).headers['cache-control'];
    expect(res('public, max-age=300')).toBe('no-store');
    expect(res('public, max-age=300', false)).toBe('no-store');
    expect(res('public, max-age=3601', true)).toBe('no-store');
    expect(res('public, max-age=3600', true)).toBe('public, max-age=3600');
  });

  describe('private cache-control exception (I-1)', () => {
    const out = (value: string, options: { publicRoute?: boolean } = {}) =>
      withStandardHeaders({ statusCode: 200, headers: { 'cache-control': value } }, CID, options)
        .headers['cache-control'];

    it('[FR-168] [NFR-013] [I-1] allows private, max-age up to 3600 on an authenticated route', () => {
      expect(out('private, max-age=300')).toBe('private, max-age=300');
      expect(out('private, max-age=0')).toBe('private, max-age=0');
      expect(out('private, max-age=3600')).toBe('private, max-age=3600');
      expect(out('private, max-age=300', { publicRoute: false })).toBe('private, max-age=300');
    });

    it('[FR-168] [NFR-013] [I-1] refuses a private max-age above 3600', () => {
      expect(out('private, max-age=3601')).toBe('no-store');
      expect(out('private, max-age=9999')).toBe('no-store');
    });

    it('[FR-168] [NFR-013] [I-1] refuses anything that is not exactly private, max-age=N', () => {
      for (const value of [
        'public, max-age=300',
        'max-age=300',
        'private',
        'private, max-age=300, immutable',
        'private, max-age=-1',
        'no-cache',
      ]) {
        expect(out(value)).toBe('no-store');
      }
    });

    it('[FR-168] [NFR-013] [I-1] a public route never gets a private policy', () => {
      expect(out('private, max-age=300', { publicRoute: true })).toBe('no-store');
    });
  });
});

describe('response validation', () => {
  const Schema = z.strictObject({ sub: z.uuid() });

  it('[PFR-013] [PFR-015] returns the parsed body when it matches the shared schema', () => {
    const body = { sub: '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60' };
    expect(parseResponseBody(Schema, body)).toEqual(body);
    const res = okValidated(Schema, body, { correlationId: CID });
    expect(res.statusCode).toBe(200);
    expect(res.headers[CORRELATION_ID_HEADER]).toBe(CID);
  });

  it('[PFR-013] [PFR-015] an off-contract body is an InternalError whose cause holds paths and codes only', () => {
    let caught: unknown;
    try {
      okValidated(Schema, { sub: 'jane.doe@example.org', extra: 1 });
    } catch (err) {
      caught = err;
    }
    expect(caught).toMatchObject({ code: 'INTERNAL_ERROR', statusCode: 500 });
    const cause = String((caught as Error).cause);
    expect(cause).toContain('sub:invalid_format');
    expect(cause).not.toContain('jane');
  });
});

describe('private cache exception across the route tables (I-1, CL-27)', () => {
  const root = path.resolve(__dirname, '..');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      const routeSource =
        entry.name.endsWith('.ts') &&
        !/\.test(-helpers)?\.ts$/.test(entry.name) &&
        !/test-helpers?\.ts$/.test(entry.name) &&
        (full.includes(`${path.sep}routes${path.sep}`) || entry.name === 'handler.ts');
      return routeSource ? [full] : [];
    });

  it('[NFR-010] [I-1] only the travel coverage route sets a private, max-age policy', () => {
    const files = walk(root);
    expect(files.length).toBeGreaterThan(20);
    const offenders = files
      .filter((file) => fs.readFileSync(file, 'utf8').includes('private, max-age'))
      .map((file) => path.relative(root, file).split(path.sep).join('/'));
    expect(offenders).toEqual(['travel/routes/coverage.ts']);
  });

  it('[NFR-010] [I-1] the coverage route policy is one private, max-age of at most one hour', () => {
    expect(COVERAGE_CACHE_CONTROL).toMatch(PRIVATE_CACHE_CONTROL_PATTERN);
    expect(
      Number(PRIVATE_CACHE_CONTROL_PATTERN.exec(COVERAGE_CACHE_CONTROL)?.[1]),
    ).toBeLessThanOrEqual(PUBLIC_CACHE_MAX_SECONDS);
  });
});
