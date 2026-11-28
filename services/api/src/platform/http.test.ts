import { describe, expect, it } from 'vitest';
import { ApiErrorSchema } from '@truffe-pet-health/shared/errors';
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
      [CORRELATION_ID_HEADER]: CID,
    });
    expect(JSON.parse(res.body ?? '')).toEqual({ status: 'ok' });
  });

  it('[PFR-015] omits x-correlation-id when none is known', () => {
    expect(baseHeaders()).toEqual({
      'content-type': 'application/json',
      'cache-control': 'no-store',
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
      [CORRELATION_ID_HEADER]: CID,
    });
    expect(withStandardHeaders({}).statusCode).toBe(200);
  });
});
