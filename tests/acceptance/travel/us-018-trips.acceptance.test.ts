import { DashboardResponseSchema } from '@truffe-pet-health/shared/api/dashboard';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STEP_TIMEOUT_MS,
  assertDevTable,
  checkOk,
  fixedPet,
  franceTo,
  getDashboard,
  parisToday,
  plus,
  startMain,
  tripTracker,
  waitDashboard,
  type PetsSuite,
  type TripTracker,
} from './helpers.ts';

/**
 * [005 US-018] [FR-046] Trips on the dashboard, re-run on dev (T038, run in T044; CL-28, CL-23).
 * Opt-in: RUN_ACCEPTANCE=1. Main user and "Rex" reused. Sign-ups: 0. One Ireland trip 25 days ahead (relative, no
 * treatment, so "action needed" when Rex's other facts pass), deleted at the end. The import half of the scenario is 007
 * and is not re-run. The status shown equals the quick-check result of the same trip.
 */
const tripsOf = (d: { trips?: unknown }): { tripId: string; name: string }[] =>
  (d.trips ?? []) as { tripId: string; name: string }[];

const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T038] US-018 trips acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)(
  'US-018 trips on the dashboard acceptance (dev)',
  { timeout: 600_000 },
  () => {
    let s: PetsSuite;
    let trips: TripTracker;
    let rexId = '';

    beforeAll(async () => {
      s = await startMain('t10e');
      assertDevTable(s.rt);
      trips = tripTracker(s);
      rexId = await fixedPet(s, 'Rex');
    }, STEP_TIMEOUT_MS);

    afterAll(async () => {
      await trips?.cleanup();
    });

    it(
      '[FR-046] [CL-23] Trips and pending imports (trip half): the dashboard lists the trip with its readiness status, soonest first, at most 3',
      async () => {
        const input = franceTo('IE', [rexId], plus(parisToday(), 25), { entryTime: '10:00' });
        const check = await checkOk(s, input);
        const view = await trips.create('QA dashboard trip', input, 'dash');
        const dash = await waitDashboard(
          s,
          (d) => tripsOf(d).some((t) => t.tripId === view.tripId),
          'dashboard lists the saved trip',
        );
        const parsed = DashboardResponseSchema.parse(dash);
        const list = parsed.trips ?? [];
        const mine = list.find((t) => t.tripId === view.tripId);
        expect(mine).toMatchObject({
          name: 'QA dashboard trip',
          destination: 'IE',
          entryDate: input.entryDate,
          entryTime: '10:00',
          petIds: [rexId],
          overall: check.overall,
        });
        expect(typeof mine?.stale).toBe('boolean');
        expect(list.length).toBeLessThanOrEqual(3);
        expect([...list].map((t) => t.entryDate)).toEqual([...list].map((t) => t.entryDate).sort());
        expect(parsed.tripsTotal ?? 0).toBeGreaterThanOrEqual(list.length);
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-046] After the trip is deleted the dashboard no longer lists it',
      async () => {
        const dash = await getDashboard(s);
        expect(dash.status).toBe(200);
        const id = tripsOf(dash.body).find((t) => t.name === 'QA dashboard trip');
        expect(id).toBeDefined();
        await trips.cleanup();
        await waitDashboard(
          s,
          (d) => !tripsOf(d).some((t) => t.name === 'QA dashboard trip'),
          'dashboard no longer lists the deleted trip',
        );
      },
      STEP_TIMEOUT_MS,
    );
  },
);
