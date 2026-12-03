// Router of the multi-route Lambdas [PFR-015]: 404 vs 405 distinction.
import { describe, expect, it } from 'vitest';
import { ok } from './http.ts';
import type { HttpResult } from './middleware/types.ts';
import { allowedMethods, pathMatcher, routeNotFound, type HttpRoute } from './router.ts';

const noop = (): Promise<HttpResult> => Promise.resolve(ok({}));
const routes: HttpRoute[] = [
  { method: 'GET', path: '/v1/pets/{petId}', handler: noop },
  { method: 'PUT', path: '/v1/pets/{petId}', handler: noop },
  { method: 'GET', path: '/v1/files/{proxy+}', handler: noop },
  { method: 'GET', path: '/v1/a.b/', handler: noop },
];

describe('router', () => {
  it('[PFR-015] matches path parameters, greedy proxies and literal dots', () => {
    expect(pathMatcher('/v1/pets/{petId}').test('/v1/pets/abc')).toBe(true);
    expect(pathMatcher('/v1/pets/{petId}').test('/v1/pets/abc/x')).toBe(false);
    expect(pathMatcher('/v1/files/{proxy+}').test('/v1/files/a/b/c')).toBe(true);
    expect(pathMatcher('/v1/a.b/').test('/v1/a.b')).toBe(true);
    expect(pathMatcher('/v1/a.b/').test('/v1/aXb')).toBe(false);
    expect(pathMatcher('/').test('/')).toBe(true);
  });

  it('[PFR-015] lists the allowed methods of a path', () => {
    expect(allowedMethods(routes, '/v1/pets/1')).toEqual(['GET', 'PUT']);
    expect(allowedMethods(routes, '/v1/unknown')).toEqual([]);
  });

  it('[PFR-015] not found: 405 for a known path, 404 otherwise', () => {
    const notFound = routeNotFound(routes);
    expect(() => notFound({ method: 'DELETE', path: '/v1/pets/1' })).toThrow(
      expect.objectContaining({ code: 'METHOD_NOT_ALLOWED', statusCode: 405 }),
    );
    expect(() => notFound({ method: 'GET', path: '/v1/other' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND', statusCode: 404 }),
    );
  });
});
