import { MetricsResponseSchema, type MetricsResponse } from '@truffe-pet-health/shared/api/metrics';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STAFF_BOOTSTRAP_MESSAGE,
  api,
  cleanupMain,
  createPet,
  deletePet,
  getPet,
  pollUntil,
  setStaffRoles,
  staffBootstrapEnabled,
  staffReq,
  staffSub,
  startMain,
  startStaff,
  sub,
  token,
  type PetsSuite,
  type StaffSession,
} from '../governance/helpers.ts';
import { assertDevTable } from '../travel/helpers.ts';

/**
 * [US-070] [FR-206] [NFR-021] Operations metrics on dev (T054, CL-31, run in T058). `GET /v1/admin/metrics`.
 * Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_STAFF_BOOTSTRAP=1 (OQ-7: the groups exist and the maintainer profile may
 * change the staff user's groups); skipped with a message otherwise.
 *
 * Users: 0 sign-ups when an earlier suite left the main user (`startMain`) and the staff user of the run (`startStaff`,
 * TOTP, the 008 helper); a missing one is created by the helpers (never more than 2 users). The staff roles are walked
 * admin+support first, then support only (one removal, closes within 60 s), and restored to admin+support in afterAll.
 * Data: ONE dog created and deleted by the main user for the "metric moved" checks; no absolute value is asserted
 * (other suites write too), only deltas and shape. Every poll is bounded at 2 minutes (CL-31). The -dev- guard refuses a
 * table without "-dev-". Test addresses are the QA addresses of the helpers.
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) {
  console.warn('[T054] US-070 acceptance skipped: set RUN_ACCEPTANCE=1.');
} else if (!bootstrapped) {
  console.warn(`[T054] US-070 acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);
}

const METRICS_PATH = '/v1/admin/metrics';
const CONFIG_PATH = '/v1/admin/ai-config';
const PET_NAME = 'QaMetrics';
const POLL_MS = 120_000;
const POLL_INTERVAL_MS = 5_000;

describe.skipIf(!enabled || !bootstrapped)(
  'US-070 operations metrics acceptance (dev)',
  { timeout: 900_000 },
  () => {
    let main: PetsSuite;
    let staff: StaffSession;
    let petId = '';
    /** Every metrics body read by the suite, scanned for personal data in the last step. */
    const bodies: unknown[] = [];

    const read = async (): Promise<MetricsResponse> => {
      const res = await staffReq<unknown>(staff, 'GET', METRICS_PATH);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      bodies.push(res.body);
      return MetricsResponseSchema.parse(res.body);
    };
    /** Current-month dogs created and dogs in stock (null when nothing is collected). */
    const dogs = (m: MetricsResponse): { created: number | null; stock: number | null } => ({
      created: m.current.petsCreated.dog.value,
      stock: m.stock.pets.dog.value,
    });

    beforeAll(async () => {
      main = await startMain('r11m');
      assertDevTable(main.rt);
      staff = await startStaff();
      await setStaffRoles(staff, ['admin', 'support']);
    }, 600_000);

    afterAll(async () => {
      await cleanupMain(main);
      if (staff !== undefined)
        await setStaffRoles(staff, ['admin', 'support']).catch((e: unknown) =>
          console.error(`[T054] staff roles restore failed: ${(e as Error).message}`),
        );
    }, 600_000);

    it('[US-070] [FR-206] An account without a staff role gets 404 NOT_FOUND on the metrics route (never 403)', async () => {
      const res = await api<{ code?: string }>(main.rt, 'GET', METRICS_PATH, {
        token: token(main),
      });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    });

    it('[US-070] [FR-206] Admin reads every aggregate for the current and the previous month, 8 goals in words', async () => {
      const m = await read();
      expect(m.previousMonth < m.month).toBe(true);
      expect(m.current.month).toBe(m.month);
      expect(m.previous.month).toBe(m.previousMonth);
      expect(m.goals.map((g) => g.id)).toHaveLength(8);
      for (const g of m.goals) expect(['met', 'not_met', 'not_enough_data']).toContain(g.status);
      // The shape is the contract's (strict schema): every FR-206 aggregate is present for both months.
      for (const month of [m.current, m.previous]) {
        for (const k of [
          'signups',
          'verifiedUsers',
          'monthlyActiveUsers',
          'petsCreated',
          'imports',
          'fieldEditRate',
          'remindersSent',
          'email',
          'exportRequests',
          'deletionRequests',
          'travelChecks',
        ] as const)
          expect(month[k], k).toBeDefined();
      }
      expect(m.aiSpend.capUsd).toBeGreaterThanOrEqual(0);
    });

    it('[US-070] [FR-206] One pet created then deleted moves the metrics (deltas only, bounded poll of 2 minutes)', async (ctx) => {
      const before = await read();
      if (before.collection === 'disabled' || before.collectedFrom === null)
        ctx.skip('Collection is disabled or has not started on dev (CD-1): no delta to observe.');
      const base = dogs(before);
      if (base.created === null || base.stock === null)
        ctx.skip('Pet counters are not collected yet: no delta to observe.');
      const created = await createPet(main, { name: PET_NAME, species: 'dog' });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      petId = created.body.pet.petId;

      const up = await pollUntil(
        'the created dog in the metrics',
        async () => {
          const m = await read();
          const d = dogs(m);
          return (d.created ?? 0) >= (base.created ?? 0) + 1 &&
            (d.stock ?? 0) >= (base.stock ?? 0) + 1
            ? d
            : undefined;
        },
        POLL_MS,
        POLL_INTERVAL_MS,
      );
      expect(up.stock).toBeGreaterThanOrEqual((base.stock ?? 0) + 1);

      const removed = await deletePet(main, petId, PET_NAME);
      expect(removed.status, JSON.stringify(removed.body)).toBeLessThan(300);
      await pollUntil(
        'the deleted dog out of the stock',
        async () => {
          const m = await read();
          // Other suites may write too: the stock must come back below the peak we saw.
          return (dogs(m).stock ?? Number.MAX_SAFE_INTEGER) < (up.stock ?? 0) ? true : undefined;
        },
        POLL_MS,
        POLL_INTERVAL_MS,
      );
      const gone = await getPet(main, petId);
      expect([404, 410]).toContain(gone.status);
      petId = '';
    }, 400_000);

    it('[US-070] [FR-206] [NFR-021] No personal data in any response: no e-mail, name, pet name, identifier or user id', () => {
      const text = JSON.stringify(bodies);
      expect(bodies.length).toBeGreaterThan(0);
      expect(text).not.toContain('@');
      for (const needle of [
        PET_NAME,
        main.user.user.email,
        staff.s.user.user.email,
        sub(main),
        staffSub(staff),
      ])
        if (needle !== '') expect(text, 'personal value').not.toContain(needle);
      if (petId !== '') expect(text).not.toContain(petId);
    });

    it('[US-070] [FR-206] Support reads the metrics but gets 404 on the configuration routes (never 403, SC-011-005)', async () => {
      await setStaffRoles(staff, ['support']);
      const m = await read();
      expect(m.goals).toHaveLength(8);
      const config = await staffReq<{ code?: string }>(staff, 'GET', CONFIG_PATH);
      expect(config.status).toBe(404);
      const put = await staffReq<{ code?: string }>(staff, 'PUT', CONFIG_PATH, {
        headers: { 'if-match': '"v0"' },
        body: {},
      });
      expect(put.status).toBe(404);
    }, 300_000);
  },
);
