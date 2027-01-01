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

const CONTRACT_004 = new URL(
  '../../specs/004-reminders-calendar-email/contracts/openapi.yaml',
  import.meta.url,
);

const CONTRACT_005 = new URL(
  '../../specs/005-health-records-dashboard/contracts/openapi.yaml',
  import.meta.url,
);

const CONTRACT_006 = new URL(
  '../../specs/006-documents-vet-contacts/contracts/openapi.yaml',
  import.meta.url,
);

const CONTRACT_007 = new URL(
  '../../specs/007-ai-import-review/contracts/openapi.yaml',
  import.meta.url,
);

const CONTRACT_008 = new URL(
  '../../specs/008-ai-governance-feedback/contracts/openapi.yaml',
  import.meta.url,
);

const CONTRACT_010 = new URL(
  '../../specs/010-travel-readiness/contracts/openapi.yaml',
  import.meta.url,
);

/** 004 contract paths have no `/v1` prefix (the server URL carries it); `/me/*` there only extends 001/002 routes. */
function contractRoutes004(spec: URL = CONTRACT_004, includeMe = false): Set<string> {
  const yaml = readFileSync(spec, 'utf8');
  const routes = new Set<string>();
  let currentPath = '';
  for (const line of yaml.split('\n')) {
    const pathMatch = /^ {2}(\/\S+):\s*$/.exec(line);
    if (pathMatch) {
      currentPath = pathMatch[1] ?? '';
      continue;
    }
    const methodMatch = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
    if (methodMatch && currentPath && (includeMe || !currentPath.startsWith('/me/'))) {
      routes.add(`${(methodMatch[1] ?? '').toUpperCase()} /v1${currentPath}`);
    }
  }
  return routes;
}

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
    expect(
      selfOnlyRoutes.every(
        (r) =>
          r.includes(' /v1/me/') ||
          r.includes(' /v1/pets') ||
          r.includes(' /v1/calendar') ||
          r.includes(' /v1/reminders') ||
          r.includes(' /v1/notifications') ||
          r.includes(' /v1/dashboard') ||
          r.includes(' /v1/documents') ||
          r.includes(' /v1/contacts') ||
          r.includes(' /v1/imports') ||
          r.includes(' /v1/travel'),
      ),
    ).toBe(true);
  });

  it('[NFR-010] every self-only route exists in the 001 to 008 contract (same method)', () => {
    const known = new Set([
      ...contractRoutes(CONTRACT_001),
      ...contractRoutes(CONTRACT_002),
      ...contractRoutes(CONTRACT_003),
      ...contractRoutes004(),
      ...contractRoutes004(CONTRACT_005),
      ...contractRoutes004(CONTRACT_006),
      ...contractRoutes004(CONTRACT_007),
      ...contractRoutes004(CONTRACT_008, true),
      ...contractRoutes004(CONTRACT_010),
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
  // 005 records and health-status routes live under /v1/pets too: they have their own tests (openapi-005.test.ts),
  // and so does the 006 primary vet route (openapi-006.test.ts) the 009 rabies status route (openapi-009.test.ts) and the 011 summary route (openapi-011.test.ts).
  const petEntries = registryKeys.filter(
    (k) =>
      k.includes(' /v1/pets') &&
      !/\/(records|health-status|primary-vet|rabies-status|summary)/.test(k),
  );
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
    for (const e of crossAccountRegistry.filter((x) => petEntries.includes(x.routeKey))) {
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

describe('reminder routes of slice 004 [NFR-010] [US-031] [US-032] [US-033] [US-034] [US-035]', () => {
  const contract004 = [...contractRoutes004()].sort();
  const PUBLIC_UNSUBSCRIBE = 'POST /v1/email/unsubscribe';
  const registryKeys = crossAccountRegistry.map((e) => e.routeKey);
  // The `?kind=dose|appointment` entries are the 005 branches of the same occurrence routes (openapi-005.test.ts).
  const reminderEntries = registryKeys.filter(
    (k) => /^\w+ \/v1\/(reminders|occurrences)/.test(k) && !k.includes('?kind='),
  );
  const reminderSelfOnly = selfOnlyRoutes.filter((k) =>
    /^\w+ \/v1\/(calendar|reminders|notifications)/.test(k),
  );

  it('[NFR-010] the 004 contract has 19 routes, 18 of them authenticated', () => {
    expect(contract004).toHaveLength(19);
    expect(contract004).toContain(PUBLIC_UNSUBSCRIBE);
  });

  it('[NFR-010] every authenticated 004 route is covered: 12 foreign-id entries + 7 self-only routes', () => {
    expect(reminderEntries).toHaveLength(12);
    expect(reminderSelfOnly).toHaveLength(7);
    // `GET /v1/reminders?petId` is a foreign-id entry on the contract route `GET /v1/reminders`, which is also self-only
    // (no petId). Compare the routes without the query string, as sets.
    const registryRoutes = reminderEntries.map((k) => k.replace(/\?.*$/, ''));
    expect(new Set([...registryRoutes, ...reminderSelfOnly])).toEqual(
      new Set(contract004.filter((k) => k !== PUBLIC_UNSUBSCRIBE)),
    );
    expect(registryKeys).not.toContain(PUBLIC_UNSUBSCRIBE);
    expect(selfOnlyRoutes).not.toContain(PUBLIC_UNSUBSCRIBE);
  });

  it('[NFR-010] entries answer 404 and send valid input (the 404 must come from the ownership check)', () => {
    const owner = {
      ownerId: 'a',
      resourceIds: {
        petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
        seriesId: '01HYYYYYYYYYYYYYYYYYYYYYYY',
        occurrenceId: '01HZZZZZZZZZZZZZZZZZZZZZZZ.01HYYYYYYYYYYYYYYYYYYYYYYY.000001',
      },
    };
    const needsIfMatch = (k: string): boolean =>
      /^(DELETE \/v1\/reminders|POST \/v1\/reminders\/\{seriesId\}\/cancel|PATCH |POST \/v1\/occurrences\/\{occurrenceId\}\/(snooze|skip|reschedule)|DELETE \/v1\/occurrences)/.test(
        k,
      );
    for (const e of crossAccountRegistry.filter((x) => reminderEntries.includes(x.routeKey))) {
      expect(e.expectedStatus, e.routeKey).toBe(404);
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      expect(
        `${req.method} ${req.path
          .replace(owner.resourceIds.occurrenceId, '{occurrenceId}')
          .replace(owner.resourceIds.seriesId, '{seriesId}')
          .replace(owner.resourceIds.petId, '{petId}')}`,
        e.routeKey,
      ).toBe(e.routeKey);
      if (needsIfMatch(e.routeKey)) expect(req.headers?.['if-match'], e.routeKey).toBe('"v1"');
      if (e.routeKey === 'POST /v1/reminders' || e.routeKey.endsWith('/done')) {
        expect(req.headers?.['idempotency-key'], e.routeKey).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
      }
    }
  });
});
