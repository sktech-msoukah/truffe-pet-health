import { beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled, loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  api,
  resolveRuntime,
  type DashboardBody,
  type ErrBody,
  type IdentityRuntime,
} from './helpers.ts';

/**
 * [US-019] [FR-045] Guided to my first pet, on dev (T032). Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_USER_B_TOKEN, the
 * access token of the account without pet already used by the cross-account suite (no sign-up here). The "coming soon"
 * import page and the archived-only link are screens (Playwright, T031); the API side is the empty dashboard.
 */
const enabled = isAcceptanceEnabled();
const tokenB = process.env.ACCEPTANCE_USER_B_TOKEN?.trim();
if (!enabled) console.warn('[T032] US-019 acceptance skipped: set RUN_ACCEPTANCE=1.');
else if (tokenB === undefined || tokenB === '')
  console.warn(
    '[T032] US-019 acceptance skipped: set ACCEPTANCE_USER_B_TOKEN (account without pet).',
  );

describe.skipIf(!enabled || tokenB === undefined || tokenB === '')(
  'US-019 acceptance (dev)',
  { timeout: 120_000 },
  () => {
    let rt: IdentityRuntime;

    beforeAll(async () => {
      rt = await resolveRuntime(loadIdentityAcceptanceEnv());
    });

    const dashboardOfB = async (): Promise<DashboardBody & ErrBody> => {
      const res = await api<DashboardBody & ErrBody>(rt, 'GET', '/v1/dashboard', {
        token: tokenB ?? '',
      });
      expect(res.status).toBe(200);
      return res.body;
    };

    it('[FR-045] empty state: an account without pet gets an empty dashboard, no error and no list', async () => {
      const pets = await api<{ items: unknown[] }>(rt, 'GET', '/v1/pets', { token: tokenB ?? '' });
      expect(pets.status).toBe(200);
      expect(pets.body.items, 'user B must own no pet for US-019').toEqual([]);
      const dash = await dashboardOfB();
      expect(dash.pets).toEqual([]);
      expect(dash.needsAttention).toEqual([]);
      expect(dash.upcoming).toEqual([]);
      expect(dash.hasArchivedPets).toBe(false);
      expect(dash.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('[FR-045] [FR-046] [FR-047] the reserved sections stay absent (nothing to render, no layout shift)', async () => {
      const dash = await dashboardOfB();
      expect(dash.trips).toBeUndefined();
      expect(dash.imports).toBeUndefined();
    });

    it('[FR-045] the dashboard needs a token: 401 without it', async () => {
      const res = await getAnonymous(rt);
      expect(res).toBe(401);
    });
  },
);

async function getAnonymous(rt: IdentityRuntime): Promise<number> {
  return (await api(rt, 'GET', '/v1/dashboard')).status;
}
