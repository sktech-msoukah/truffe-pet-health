import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STEP_TIMEOUT_MS,
  assertDevTable,
  deletePlanRaw,
  fixedPet,
  franceTo,
  getCalendar,
  getPlan,
  getSeries,
  parisToday,
  plus,
  pollUntil,
  postDeadlineReminders,
  putPlanRaw,
  startMain,
  tripTracker,
  type PetsSuite,
  type TripInput,
  type TripTracker,
} from './helpers.ts';

/**
 * [US-056] [FR-171] [FR-172] Reminders from the trip checklist, on dev (T038, run in T044; CL-28).
 * Opt-in: RUN_ACCEPTANCE=1. Main user and "Rex" reused. Sign-ups: 0. Relative dates: one Ireland trip at today + 40 days
 * (both default lead times) and one at today + 20 days (only the short one); the literal 2026-11-20 / 2026-12-13 dates
 * are unit tests with an injected clock. The readiness shown by the reminder notification is a sender unit test (the dev
 * sweep would fire after the run); here the series, its lead days and `sourceTripId` are read through the 004 reminders
 * API. Deadline reminders are created with one confirmation, then "all", and removed with the trip (deleted at the end).
 * Creates: 2 trips, up to 4 reminder series (all deleted with their trip).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T038] US-056 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-056 trip reminders acceptance (dev)', { timeout: 900_000 }, () => {
  let s: PetsSuite;
  let trips: TripTracker;
  let rexId = '';
  const today = parisToday();
  const far = plus(today, 40);
  const near = plus(today, 20);
  const irish = (date: string): TripInput => franceTo('IE', [rexId], date, { entryTime: '10:00' });
  let farId = '';
  let farVersion = 0;
  let defaultSeries = '';
  let proposalIds: string[] = [];
  const created: string[] = [];

  beforeAll(async () => {
    s = await startMain('t10d');
    assertDevTable(s.rt);
    trips = tripTracker(s);
    rexId = await fixedPet(s, 'Rex');
  }, STEP_TIMEOUT_MS);

  afterAll(async () => {
    await trips?.cleanup();
  });

  it(
    '[FR-172] Trip reminders: a trip 40 days ahead gets the default trip reminder with both lead times, linked to the trip',
    async () => {
      const view = await trips.create('QA trip far', irish(far), 'far');
      farId = view.tripId;
      farVersion = view.version;
      expect(view.defaultReminder).toBeDefined();
      defaultSeries = view.defaultReminder?.seriesId ?? '';
      const got = await getSeries(s, defaultSeries);
      // Proposals first: a failing series assertion below must not leave the later steps without proposal ids.
      proposalIds = view.deadlineProposals.map((p) => p.proposalId);
      expect(view.deadlineProposals.map((p) => p.kind)).toEqual(
        expect.arrayContaining(['ech_window_opens', 'ech_window_closes_soon']),
      );
      expect(view.deadlineProposals.every((p) => !p.created)).toBe(true);
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      expect(got.body.series.leadDays).toEqual(expect.arrayContaining([30, 7]));
      expect((got.body.series as unknown as Record<string, unknown>).sourceTripId).toBe(farId);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-172] Trip reminders: a trip 20 days ahead only gets the 7-day lead time (the 30-day one is already past)',
    async () => {
      const view = await trips.create('QA trip near', irish(near), 'near');
      const series = await getSeries(s, view.defaultReminder?.seriesId ?? '');
      expect(series.status).toBe(200);
      expect(series.body.series.leadDays).toContain(7);
      expect(series.body.series.leadDays).not.toContain(30);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-171] [CL-21] Nothing without confirmation: opening the trip creates no deadline reminder',
    async () => {
      const view = await getPlan(s, farId);
      expect(view.reminders.filter((r) => r.kind === 'trip_deadline')).toHaveLength(0);
      expect(view.deadlineProposals.every((p) => !p.created)).toBe(true);
      expect(view.deadlineProposals.length).toBeGreaterThanOrEqual(2);
      expect(proposalIds.length).toBeGreaterThanOrEqual(2);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-171] [CL-21] One by one, then all: exactly the selected reminder is created, then the others, and the first is not duplicated',
    async () => {
      const first = proposalIds[0] ?? '';
      const one = await postDeadlineReminders(s, farId, [first], 'one');
      expect(one.status, JSON.stringify(one.body)).toBe(200);
      expect(one.body.created).toHaveLength(1);
      expect(one.body.created[0]).toMatchObject({ kind: 'trip_deadline', proposalId: first });
      created.push(...one.body.created.map((r) => r.seriesId));

      const all = await postDeadlineReminders(s, farId, proposalIds, 'all');
      expect(all.status, JSON.stringify(all.body)).toBe(200);
      expect(all.body.created).toHaveLength(proposalIds.length - 1);
      expect(all.body.existing.map((r) => r.proposalId)).toContain(first);
      created.push(...all.body.created.map((r) => r.seriesId));
      expect(new Set(created).size).toBe(created.length);
      for (const id of created) {
        const got = await getSeries(s, id);
        expect(got.status).toBe(200);
        expect((got.body.series as unknown as Record<string, unknown>).sourceTripId).toBe(farId);
      }
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-172] [CL-20] Trip date changed: the unchanged default reminder moves with the entry date',
    async () => {
      const view = await getPlan(s, farId);
      const moved = plus(far, 1);
      const res = await putPlanRaw(s, farId, 'QA trip far', irish(moved), view.version);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const after = await getPlan(s, farId);
      farVersion = after.version;
      expect(after.entryDate).toBe(moved);
      expect(after.defaultReminder?.matchesEntry).toBe(true);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-172] [CL-22] Trip in the calendar: the trip appears on the calendar between its entry date and return',
    async () => {
      const day = plus(far, 1);
      const cal = await getCalendar(s, plus(day, -1), plus(day, 1));
      expect(cal.status).toBe(200);
      // CL-22: trips are a separate layer (`trips[]`), calendar items carry no trip id.
      const layer = (cal.body as unknown as { trips?: { tripId: string }[] }).trips ?? [];
      expect(layer.map((t) => t.tripId)).toContain(farId);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] [CL-19] Delete the trip: its pending trip reminders are removed (polled, 60 s at most)',
    async () => {
      const res = await deletePlanRaw(s, farId, farVersion);
      expect(res.status).toBe(204);
      trips.forget(farId);
      const gone = await pollUntil(
        'trip reminders removed',
        async () => {
          for (const id of [defaultSeries, ...created]) {
            const got = await getSeries(s, id);
            if (got.status !== 404 && got.body.series?.state !== 'cancelled') return undefined;
          }
          return true;
        },
        60_000,
        3_000,
      );
      expect(gone).toBe(true);
    },
    STEP_TIMEOUT_MS,
  );
});
