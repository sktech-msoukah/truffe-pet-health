import { describe, expect, it } from 'vitest';

import { loadAcceptanceEnv } from '../../support/env.ts';
import { assertRegistryValid, crossAccountRegistry, type OwnerIds } from './registry.ts';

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
