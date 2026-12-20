import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  assertRegistryValid,
  crossAccountRegistry,
  selfOnlyRoutes,
  findDuplicateRouteKeys,
  isValidRouteKey,
  validateEntry,
  type CrossAccountEntry,
} from '../acceptance/cross-account/registry.ts';

const entry = (routeKey: string): CrossAccountEntry => ({
  routeKey,
  buildRequest: () => ({ method: 'GET', path: '/x' }),
  expectedStatus: 404,
});

describe('cross-account registry helpers [PFR-026][NFR-010]', () => {
  it('[PFR-026] routeKey must be "METHOD /path"', () => {
    expect(isValidRouteKey('GET /pets/{petId}')).toBe(true);
    expect(isValidRouteKey('DELETE /pets')).toBe(true);
    expect(isValidRouteKey('get /pets')).toBe(false);
    expect(isValidRouteKey('GET pets')).toBe(false);
    expect(isValidRouteKey('FETCH /pets')).toBe(false);
    expect(isValidRouteKey('GET /pets extra')).toBe(false);
  });

  it('[NFR-010] a valid entry has no problems', () => {
    expect(validateEntry(entry('GET /pets/{petId}'))).toEqual([]);
  });

  it('[NFR-010] rejects a bad routeKey, a non-function builder and a status other than 404', () => {
    const bad = {
      routeKey: 'oops',
      buildRequest: 'nope',
      expectedStatus: 403,
    } as unknown as CrossAccountEntry;
    expect(validateEntry(bad)).toHaveLength(3);
  });

  it('[PFR-026] detects duplicate routeKeys', () => {
    const entries = [entry('GET /a'), entry('GET /b'), entry('GET /a')];
    expect(findDuplicateRouteKeys(entries)).toEqual(['GET /a']);
    expect(() => assertRegistryValid(entries)).toThrow(/duplicate routeKey "GET \/a"/);
  });

  it('[PFR-026] the shipped registry is valid', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
  });
});

describe('self-only routes of slice 001 [NFR-010]', () => {
  it('[NFR-010] every self-only route is a valid unique "METHOD /path"', () => {
    expect(selfOnlyRoutes.every((r) => isValidRouteKey(r))).toBe(true);
    expect(new Set(selfOnlyRoutes).size).toBe(selfOnlyRoutes.length);
    expect(selfOnlyRoutes.every((r) => r.includes(' /v1/me/'))).toBe(true);
  });

  it('[NFR-010] every self-only route exists in the 001 contract', () => {
    const yaml = readFileSync(
      new URL('../../specs/001-identity-access-i18n-pwa/contracts/openapi.yaml', import.meta.url),
      'utf8',
    );
    const paths = new Set([...yaml.matchAll(/^ {2}(\/v1\/\S+):\s*$/gm)].map((m) => m[1]));
    for (const route of selfOnlyRoutes) {
      expect(paths.has(route.split(' ')[1] ?? ''), route).toBe(true);
    }
  });
});
