import { ImportAllowanceSchema, currentVersion } from '@truffe-pet-health/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadAcceptanceEnv } from '../../support/env.ts';
import {
  assertForeignReferencesValid,
  assertRegistryValid,
  crossAccountRegistry,
  foreignReferenceRegistry,
  listIsolationRegistry,
  staffRoutes008,
  staffRoutes009,
  type OwnerIds,
} from './registry.ts';

/**
 * [PFR-026][NFR-010] User B must get 404 (never 403, never data) on user A's resources.
 * Needs ACCEPTANCE_USER_A_ID, ACCEPTANCE_USER_A_TOKEN, ACCEPTANCE_USER_B_TOKEN and optionally
 * ACCEPTANCE_RESOURCE_IDS (JSON object of resource ids owned by user A).
 */
const userAId = process.env.ACCEPTANCE_USER_A_ID?.trim();
const userAToken = process.env.ACCEPTANCE_USER_A_TOKEN?.trim();
const userBToken = process.env.ACCEPTANCE_USER_B_TOKEN?.trim();
const hasTokens = Boolean(userAId && userAToken && userBToken);
const hasRoutes = crossAccountRegistry.length > 0;

if (!hasRoutes) {
  console.warn(
    '[PFR-026] cross-account suite skipped: the route registry is empty (filled from slice 001).',
  );
} else if (!hasTokens) {
  console.warn(
    '[PFR-026] cross-account suite skipped: set ACCEPTANCE_USER_A_ID, ACCEPTANCE_USER_A_TOKEN and ACCEPTANCE_USER_B_TOKEN.',
  );
}

describe('[PFR-026] cross-account registry', () => {
  it('[PFR-026] registry is valid', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
  });

  it('[NFR-010] the 006 reference and list entries are valid', () => {
    expect(() =>
      assertForeignReferencesValid(foreignReferenceRegistry, listIsolationRegistry),
    ).not.toThrow();
  });
});

describe.skipIf(!hasRoutes || !hasTokens)(
  '[PFR-026][NFR-010] cross-account access returns 404',
  () => {
    const { apiUrl } = loadAcceptanceEnv();
    const owner: OwnerIds = {
      ownerId: userAId ?? '',
      resourceIds: JSON.parse(process.env.ACCEPTANCE_RESOURCE_IDS ?? '{}') as Record<
        string,
        string
      >,
    };

    // [NFR-010] [FR-124] 007 (CL-03, CL-34): `POST /v1/imports` checks DISC-2 before the ownership of the pet or of the vault
    // document, so user B acknowledges DISC-2 first (idempotent; the current seq of the manifest). Without it the two
    // create entries would answer 409 ACKNOWLEDGEMENT_REQUIRED, never the 404 under test.
    beforeAll(async () => {
      const seq = currentVersion('disc2', new Date())?.seq ?? 1;
      const res = await fetch(`${apiUrl}/v1/me/acceptances`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${userBToken ?? ''}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ items: [{ docType: 'disc2', seq }] }),
      });
      expect(res.status, 'user B acknowledges DISC-2').toBe(200);
    });

    for (const entry of crossAccountRegistry) {
      it(`[NFR-010] ${entry.routeKey} as user B returns ${entry.expectedStatus}`, async () => {
        const req = entry.buildRequest(owner);
        const res = await fetch(`${apiUrl}${req.path}`, {
          method: req.method,
          headers: {
            authorization: `Bearer ${userBToken ?? ''}`,
            ...(req.headers ?? {}),
            ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
        });
        expect(res.status).toBe(entry.expectedStatus);
      });
    }
  },
);

/**
 * [NFR-010] [CL-17] [CL-23] 006: user B on B's own pet and record naming a resource of user A, and B's lists.
 * Needs ACCEPTANCE_USER_B_RESOURCE_IDS (JSON: `petId` of an active pet of user B and `recordId` of a visit of that pet)
 * on top of the variables above.
 */
const userBResourceIds = JSON.parse(process.env.ACCEPTANCE_USER_B_RESOURCE_IDS ?? '{}') as Record<
  string,
  string
>;
const hasOwnIds = Boolean(userBResourceIds.petId && userBResourceIds.recordId);
if (hasTokens && !hasOwnIds) {
  console.warn(
    '[NFR-010] cross-account 006 reference checks skipped: set ACCEPTANCE_USER_B_RESOURCE_IDS (petId, recordId of user B).',
  );
}

const callAsB = async (
  apiUrl: string,
  req: ReturnType<(typeof crossAccountRegistry)[number]['buildRequest']>,
): Promise<Response> =>
  fetch(`${apiUrl}${req.path}`, {
    method: req.method,
    headers: {
      authorization: `Bearer ${userBToken ?? ''}`,
      ...(req.headers ?? {}),
      ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
  });

describe.skipIf(!hasTokens)('[NFR-010] 006 and 007 lists of user B never show user A items', () => {
  const { apiUrl } = loadAcceptanceEnv();
  const owner: OwnerIds = {
    ownerId: userAId ?? '',
    resourceIds: JSON.parse(process.env.ACCEPTANCE_RESOURCE_IDS ?? '{}') as Record<string, string>,
  };
  for (const entry of listIsolationRegistry) {
    it(`[NFR-010] ${entry.routeKey} as user B answers ${entry.expectedStatus} without an item of user A`, async () => {
      const res = await callAsB(apiUrl, entry.buildRequest(owner));
      expect(res.status).toBe(entry.expectedStatus);
      const body = (await res.json()) as Record<string, Record<string, unknown>[]>;
      const ids = (body[entry.itemsKey] ?? []).map((item) => String(item[entry.idKey]));
      for (const foreign of entry.foreignIds(owner)) expect(ids).not.toContain(foreign);
    });
  }
});

describe.skipIf(!hasTokens || !hasOwnIds)(
  '[NFR-010] 006 foreign references from user B own pet and record',
  () => {
    const { apiUrl } = loadAcceptanceEnv();
    const owner: OwnerIds = {
      ownerId: userAId ?? '',
      resourceIds: JSON.parse(process.env.ACCEPTANCE_RESOURCE_IDS ?? '{}') as Record<
        string,
        string
      >,
    };
    const own: OwnerIds = { ownerId: 'b', resourceIds: userBResourceIds };
    for (const entry of foreignReferenceRegistry) {
      it(`[NFR-010] ${entry.routeKey} as user B returns ${entry.expectedStatus}`, async () => {
        const res = await callAsB(apiUrl, entry.buildRequest(owner, own));
        expect(res.status).toBe(entry.expectedStatus);
        if (entry.expectedIssue) {
          const body = (await res.json()) as {
            code: string;
            details?: { issues?: { path: (string | number)[]; code: string }[] };
          };
          expect(body.code).toBe('VALIDATION_FAILED');
          expect(body.details?.issues).toContainEqual(
            expect.objectContaining({
              path: [...entry.expectedIssue.path],
              code: entry.expectedIssue.code,
            }),
          );
        }
      });
    }
  },
);

/**
 * [NFR-010] [FR-148] [FR-212] 008: the allowance shows only user B (a smuggled `userId` or `sub` is ignored), and every
 * back-office route of 008 answers 404 to user B (not staff). With `ACCEPTANCE_RULES_EDITOR_TOKEN` (a staff member
 * whose only role is `rules-editor`) the routes that role does not open answer 404 too (staff without the role).
 */
const rulesEditorToken = process.env.ACCEPTANCE_RULES_EDITOR_TOKEN?.trim();

describe.skipIf(!hasTokens)('[NFR-010] 008 allowance and staff routes', () => {
  const { apiUrl } = loadAcceptanceEnv();
  const owner: OwnerIds = {
    ownerId: userAId ?? '',
    resourceIds: JSON.parse(process.env.ACCEPTANCE_RESOURCE_IDS ?? '{}') as Record<string, string>,
  };
  const call = (
    token: string | undefined,
    req: ReturnType<(typeof staffRoutes008)[number]['buildRequest']>,
  ) =>
    fetch(`${apiUrl}${req.path}`, {
      method: req.method,
      headers: {
        authorization: `Bearer ${token ?? ''}`,
        ...(req.headers ?? {}),
        ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
    });

  it("[NFR-010] GET /v1/me/import-allowance as user B shows B's own allowance, whatever id is smuggled in", async () => {
    const plain = await call(userBToken, { method: 'GET', path: '/v1/me/import-allowance' });
    expect(plain.status).toBe(200);
    const own = ImportAllowanceSchema.parse(await plain.json());
    const smuggled = await call(userBToken, {
      method: 'GET',
      path: `/v1/me/import-allowance?userId=${owner.ownerId}&sub=${owner.ownerId}`,
    });
    // the platform may refuse unknown query keys (400) or ignore them (200 with the same body); never A's data
    if (smuggled.status === 200) {
      expect(ImportAllowanceSchema.parse(await smuggled.json())).toEqual(own);
    } else {
      expect(smuggled.status).toBe(400);
    }
  });

  for (const entry of staffRoutes008) {
    it(`[NFR-013] ${entry.routeKey} as non-staff user B returns 404`, async () => {
      const res = await call(userBToken, entry.buildRequest(owner));
      expect(res.status).toBe(404);
    });
  }

  describe.skipIf(!rulesEditorToken)('staff without the role', () => {
    for (const entry of staffRoutes008.filter((e) => !e.roles.includes('rules-editor'))) {
      it(`[NFR-013] ${entry.routeKey} as a rules editor returns 404`, async () => {
        const res = await call(rulesEditorToken, entry.buildRequest(owner));
        expect(res.status).toBe(404);
      });
    }
  });
});

/**
 * [NFR-013] [FR-200] 009: the 8 rules administration routes answer 404 to non-staff user B and, with
 * `ACCEPTANCE_SUPPORT_TOKEN` (a staff member whose only role is `support`), to a support-only caller too (CL-25).
 */
const supportToken = process.env.ACCEPTANCE_SUPPORT_TOKEN?.trim();

describe.skipIf(!hasTokens)('[NFR-013] 009 rules administration routes', () => {
  const { apiUrl } = loadAcceptanceEnv();
  const owner: OwnerIds = {
    ownerId: userAId ?? '',
    resourceIds: JSON.parse(process.env.ACCEPTANCE_RESOURCE_IDS ?? '{}') as Record<string, string>,
  };
  const call = (
    token: string | undefined,
    req: ReturnType<(typeof staffRoutes009)[number]['buildRequest']>,
  ) =>
    fetch(`${apiUrl}${req.path}`, {
      method: req.method,
      headers: {
        authorization: `Bearer ${token ?? ''}`,
        ...(req.headers ?? {}),
        ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
    });

  for (const entry of staffRoutes009) {
    it(`[NFR-013] ${entry.routeKey} as non-staff user B returns 404`, async () => {
      expect((await call(userBToken, entry.buildRequest(owner))).status).toBe(404);
    });
  }

  describe.skipIf(!supportToken)('support-only staff', () => {
    for (const entry of staffRoutes009) {
      it(`[NFR-013] ${entry.routeKey} as a support-only member returns 404`, async () => {
        expect((await call(supportToken, entry.buildRequest(owner))).status).toBe(404);
      });
    }
  });
});
