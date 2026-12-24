import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  assertRegistryValid,
  crossAccountRegistry,
  nonStaffRoutes,
  selfOnlyRoutes,
  findDuplicateRouteKeys,
  isValidRouteKey,
  validateEntry,
  type CrossAccountEntry,
} from '../acceptance/cross-account/registry.ts';

/** Every `METHOD /v1/...` pair of an OpenAPI contract (path keys at two-space indent, methods at four). */
function contractRoutes(specPath: URL): Set<string> {
  const yaml = readFileSync(specPath, 'utf8');
  const routes = new Set<string>();
  let currentPath = '';
  for (const line of yaml.split('\n')) {
    const pathMatch = /^ {2}(\/v1\/\S+):\s*$/.exec(line);
    if (pathMatch) {
      currentPath = pathMatch[1] ?? '';
      continue;
    }
    const methodMatch = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
    if (methodMatch && currentPath) {
      routes.add(`${(methodMatch[1] ?? '').toUpperCase()} ${currentPath}`);
    }
  }
  return routes;
}

const CONTRACT_001 = new URL(
  '../../specs/001-identity-access-i18n-pwa/contracts/openapi.yaml',
  import.meta.url,
);
const CONTRACT_002 = new URL(
  '../../specs/002-account-privacy-backoffice/contracts/openapi.yaml',
  import.meta.url,
);

const CONTRACT_003 = new URL(
  '../../specs/003-pet-profiles-weight/contracts/openapi.yaml',
  import.meta.url,
);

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
    expect(selfOnlyRoutes.every((r) => r.includes(' /v1/me/') || r.includes(' /v1/pets'))).toBe(
      true,
    );
  });

  it('[NFR-010] every self-only route exists in the 001, 002 or 003 contract (same method)', () => {
    const known = new Set([
      ...contractRoutes(CONTRACT_001),
      ...contractRoutes(CONTRACT_002),
      ...contractRoutes(CONTRACT_003),
    ]);
    for (const route of selfOnlyRoutes) {
      expect(known.has(route), route).toBe(true);
    }
  });

  it('[NFR-010] no export-by-id route is listed as self-only (they are foreign-id entries)', () => {
    expect(selfOnlyRoutes.some((r) => r.includes('/v1/me/exports/{exportId}'))).toBe(false);
    expect(crossAccountRegistry.map((e) => e.routeKey)).toEqual(
      expect.arrayContaining([
        'GET /v1/me/exports/{exportId}',
        'GET /v1/me/exports/{exportId}/download',
      ]),
    );
  });
});

describe('non-staff routes of slice 002 [FR-190][NFR-010]', () => {
  it('[FR-190] every entry is a valid unique "METHOD /v1/admin/..." route', () => {
    expect(nonStaffRoutes.every((r) => isValidRouteKey(r))).toBe(true);
    expect(new Set(nonStaffRoutes).size).toBe(nonStaffRoutes.length);
    expect(nonStaffRoutes.every((r) => r.includes(' /v1/admin/'))).toBe(true);
  });

  it('[FR-190] the list is exactly the 002 contract admin routes (no route missing, none extra)', () => {
    const contractAdmin = [...contractRoutes(CONTRACT_002)]
      .filter((r) => r.includes(' /v1/admin/'))
      .sort();
    expect([...nonStaffRoutes].sort()).toEqual(contractAdmin);
  });
});

const IF_MATCH_ROUTES = [
  'PATCH /v1/pets/{petId}',
  'DELETE /v1/pets/{petId}/identification',
  'DELETE /v1/pets/{petId}/passport',
  'POST /v1/pets/{petId}/status',
  'PUT /v1/pets/{petId}/weights/{weightId}',
  'DELETE /v1/pets/{petId}/weights/{weightId}',
];

describe('pet routes of slice 003 [NFR-010] [US-020] [US-021] [US-022] [US-023]', () => {
  const contract003 = [...contractRoutes(CONTRACT_003)].sort();
  const registryKeys = crossAccountRegistry.map((e) => e.routeKey);
  const petEntries = registryKeys.filter((k) => k.includes(' /v1/pets'));
  const petSelfOnly = selfOnlyRoutes.filter((k) => k.includes(' /v1/pets'));

  it('[NFR-010] the 003 contract has 19 routes, all under /v1/pets', () => {
    expect(contract003).toHaveLength(19);
    expect(contract003.every((r) => r.includes(' /v1/pets'))).toBe(true);
  });

  it('[NFR-010] every 003 route is covered once: 16 foreign-id entries + 3 self-only collection routes', () => {
    expect(petEntries).toHaveLength(16);
    expect(petSelfOnly.sort()).toEqual([
      'GET /v1/pets',
      'POST /v1/pets',
      'POST /v1/pets/identification-check',
    ]);
    expect([...petEntries, ...petSelfOnly].sort()).toEqual(contract003);
  });

  it('[NFR-010] entries answer 404 and send valid input (the 404 must come from the ownership check)', () => {
    const owner = {
      ownerId: 'a',
      resourceIds: {
        petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
        weightId: '01HYYYYYYYYYYYYYYYYYYYYYYY',
        photoId: '01HXXXXXXXXXXXXXXXXXXXXXXX',
      },
    };
    for (const e of crossAccountRegistry.filter((x) => x.routeKey.includes(' /v1/pets'))) {
      expect(e.expectedStatus, e.routeKey).toBe(404);
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      expect(
        `${req.method} ${req.path
          .replace(owner.resourceIds.petId, '{petId}')
          .replace(owner.resourceIds.weightId, '{weightId}')
          .replace(owner.resourceIds.photoId, '{photoId}')}`,
        e.routeKey,
      ).toBe(e.routeKey);
      if (IF_MATCH_ROUTES.includes(e.routeKey)) {
        expect(req.headers?.['if-match'], e.routeKey).toBeDefined();
      }
      if (e.routeKey === 'POST /v1/pets/{petId}/weights') {
        expect(req.headers?.['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
      }
    }
  });
});
