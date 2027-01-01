import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import { startStaff } from '../governance/helpers.ts';
import { readIsolatedState } from '../reminders/helpers.ts';
import {
  chipNumber,
  cloneContent,
  createDraftRaw,
  discardOpenDraft,
  putDraftRaw,
  putIdentification,
  rabiesRecord,
  useRulesEditorRole,
  viewOf,
} from '../rules/helpers.ts';
import {
  NOTIFY_POLL_INTERVAL_MS,
  NOTIFY_POLL_TIMEOUT_MS,
  STEP_TIMEOUT_MS,
  UNKNOWN_ID,
  api,
  assertDevTable,
  deletePlanRaw,
  entryAhead,
  expectMatchesLocal,
  createPlainDog,
  deletePetsQuietly,
  franceTo,
  getPlan,
  getPlanRaw,
  listNotifications,
  listResults,
  listTripIds,
  localEvaluate,
  localPetFacts,
  parisToday,
  planPath,
  plus,
  pollUntil,
  postDeadlineReminders,
  projectApi,
  putPlanRaw,
  seedContent,
  sleep,
  startMain,
  token,
  tracker,
  tripTracker,
  type PetsSuite,
  type Tracker,
  type TravelPet,
  type TripInput,
  type TripTracker,
} from './helpers.ts';

/**
 * [US-054] [FR-164] [NFR-034] [NFR-010] Saved trips kept up to date, on dev (T038, run in T044; CL-28).
 * Opt-in: RUN_ACCEPTANCE=1. Main user reused, dedicated dog "Tico" (microchip, no rabies record at first; created and deleted). Sign-ups: 0. Relative dates: the Ireland trip enters 30 hours
 * after the run (destination time, next quarter hour); a vet echinococcus treatment is recorded 1 hour ago with the zone
 * Europe/Dublin (in the window). The in-app notification (type `trip_result_changed`) is polled on the stream
 * re-evaluator for at most 100 s (3 s interval), and the notification list is read only (the plan is NOT opened in
 * between: a view would re-evaluate it first). The email part is [ENV-BLOCKED: OQ-1] (sender skipped, as in 004).
 * SC-010-003: the fixture makes the overall result change (a rabies vaccination is recorded after the vet treatment), the
 * notification is always asserted (no conditional skip) and its latency after the record write is logged.
 * Depth-only (no dev publication, CL-28): re-evaluation on a rules change and the fan-out, past trips (a trip entry
 * cannot be in the past within a run: on dev `scope=past` must answer and not list our upcoming trips).
 * Creates: 1 pet, 1 trip, 2 records. All are deleted at the end.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T038] US-054 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-054 saved trips acceptance (dev)', { timeout: 900_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let trips: TripTracker;
  let petId = '';
  let pet: TravelPet | undefined;
  const today = parisToday();
  const content = seedContent(today);
  const zone = content.countryZones.IE ?? 'Europe/Dublin';
  const entry = entryAhead(30, zone);
  const input = (): TripInput => franceTo('IE', [petId], entry.date, { entryTime: entry.time });
  let tripId = '';
  let version = 0;
  let before = '';
  let afterLocal = '';
  const notificationsOf = async (id: string): Promise<{ from: unknown; to: unknown }[]> => {
    const res = await listNotifications(s, 50);
    expect(res.status).toBe(200);
    return res.body.items
      .filter((n) => n.type === 'trip_result_changed' && n.params.tripId === id)
      .map((n) => ({ from: n.params.from, to: n.params.to }));
  };

  beforeAll(async () => {
    s = await startMain('t10c');
    assertDevTable(s.rt);
    t = tracker(s);
    trips = tripTracker(s);
    // SC-010-003 fixture: a dedicated dog of the same user with a microchip and NO rabies record, so the overall result is
    // "cannot determine" until the rabies vaccination is recorded (then it changes: the passport is still missing).
    pet = await createPlainDog(s, 'Tico');
    petId = pet.petId;
    await putIdentification(s, petId, {
      type: 'microchip',
      number: chipNumber(s.runId, 5),
      date: plus(today, -700),
    });
  }, STEP_TIMEOUT_MS);

  afterAll(async () => {
    await trips?.cleanup();
    await t?.cleanup();
    await deletePetsQuietly(s, pet === undefined ? [] : [pet]);
  });

  it(
    '[FR-164] [FR-169] Save the trip: it is evaluated, the first result is stored with its rules version, and equals the local engine run',
    async () => {
      const view = await trips.create('QA trip Ireland', input(), 'a');
      tripId = view.tripId;
      version = view.version;
      before = view.result.overall;
      expect(view.latest.overall).toBe(before);
      const ech = view.result.pets[0]?.items.find((i) => i.item === 'echinococcus');
      expect(ech?.status).toBe('action_needed');
      const stored = await listResults(s, tripId);
      expect(stored.length).toBe(1);
      expect(stored[0]?.trigger).toBe('create');
      expect(stored[0]?.rules?.version).toBe(view.result.rules?.version);
      expectMatchesLocal(
        view.result,
        localEvaluate({
          content,
          version: view.result.rules?.version ?? '2026.1',
          today,
          trip: input(),
          pets: [await localPetFacts(s, petId, today)],
        }),
      );
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] [CL-15] Re-evaluated on view: opening an unchanged trip stores no new result and sends no notification',
    async () => {
      const count = (await listResults(s, tripId)).length;
      const view = await getPlan(s, tripId);
      version = view.version;
      expect(view.result.overall).toBe(before);
      expect((await listResults(s, tripId)).length).toBe(count);
      expect(await notificationsOf(tripId)).toHaveLength(0);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] [NFR-034] Re-evaluation on data change: a vet treatment recorded in the window notifies once in-app when the overall result changes, as the local engine says',
    async () => {
      const at = entryAhead(-1, 'Europe/Dublin', Date.now());
      await t.createOk(petId, {
        category: 'antiparasitic',
        type: 'echinococcus',
        administeredBy: 'vet',
        date: at.date,
        time: at.time,
        timeZone: 'Europe/Dublin',
        vetName: 'QA Vet',
        clinic: 'QA Clinic',
      });
      // The treatment alone does not change the overall result (rabies still unknown): no notification yet.
      // The rabies vaccination then does (SC-010-003): the notification must come within the poll budget.
      await t.createOk(petId, rabiesRecord(plus(today, -60), plus(today, 300)));
      const wrote = Date.now();
      const local = localEvaluate({
        content,
        version: '2026.1',
        today,
        trip: input(),
        pets: [await localPetFacts(s, petId, today)],
      });
      afterLocal = local.overall;
      const ech = local.pets[0]?.items.find((i) => i.item === 'echinococcus');
      expect(ech?.status, 'the treatment is inside the window').toBe('pass');
      expect(afterLocal, 'the fixture must change the overall result (SC-010-003)').not.toBe(
        before,
      );
      const found = await pollUntil(
        'trip_result_changed notification (stream re-evaluator)',
        async () => {
          const list = await notificationsOf(tripId);
          return list.length > 0 ? list : undefined;
        },
        NOTIFY_POLL_TIMEOUT_MS,
        NOTIFY_POLL_INTERVAL_MS,
      );
      const latencyMs = Date.now() - wrote;
      console.warn(`[SC-010-003] trip_result_changed seen ${latencyMs} ms after the record write`);
      expect(latencyMs).toBeLessThanOrEqual(120_000);
      expect(found[0]).toEqual({ from: before, to: afterLocal });
      await sleep(6_000);
      expect(await notificationsOf(tripId)).toHaveLength(1);
      const stored = await listResults(s, tripId);
      expect(stored[0]?.trigger).toBe('pet_change');
      expect(stored[0]?.overall).toBe(afterLocal);
      expect(stored.length).toBeLessThanOrEqual(10);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] [CL-16] No notification for my own trip edit: the new result is returned and no notification is added',
    async () => {
      const count = (await notificationsOf(tripId)).length;
      const current = await getPlan(s, tripId);
      const edited: TripInput = { ...input(), destination: 'ES', entryTime: null };
      const res = await putPlanRaw(s, tripId, 'QA trip Spain', edited, current.version);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const view = await getPlan(s, tripId);
      version = view.version;
      expect(view.destination).toBe('ES');
      expect(projectApi(view.result).overall).toBe(view.latest.overall);
      await sleep(15_000);
      expect(await notificationsOf(tripId)).toHaveLength(count);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[NFR-034] [CL-19] Edit with a stale copy: the second save answers 409, nothing is overwritten',
    async () => {
      const first = await putPlanRaw(
        s,
        tripId,
        'QA first save',
        { ...input(), destination: 'ES', entryTime: null },
        version,
      );
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      const second = await putPlanRaw(
        s,
        tripId,
        'QA second save',
        { ...input(), destination: 'ES', entryTime: null },
        version,
      );
      expect(second.status).toBe(409);
      const view = await getPlan(s, tripId);
      expect(view.name).toBe('QA first save');
      version = view.version;
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] [CL-28] Non-publication catalogue change is ignored: a saved draft changes no stored result and sends no notification (only if a staff user of an earlier suite exists, else skipped)',
    async (ctx) => {
      // Sign-ups: 0. The staff user is the one the governance suite saved in this run (tag `g8st`, governance/helpers.ts).
      // Without it the step is skipped, as the dev note says.
      if (readIsolatedState().g8st === undefined) {
        console.warn('[T038] US-054 draft step skipped: no staff user from an earlier suite.');
        ctx.skip();
      }
      const st = await startStaff();
      await useRulesEditorRole(st);
      const resultsBefore = (await listResults(s, tripId)).length;
      const notificationsBefore = (await notificationsOf(tripId)).length;
      const overallBefore = (await getPlan(s, tripId)).latest.overall;
      try {
        await discardOpenDraft(st);
        const created = await createDraftRaw(st);
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        const draft = viewOf(created.body);
        const content = cloneContent(draft.content);
        const rule = content.rules['RULE-ECH-1'];
        rule.params.minHours = rule.params.minHours === 23 ? 24 : 23;
        const saved = await putDraftRaw(
          st,
          draft.version,
          content,
          draft.rowVersion,
          'T038 acceptance: non-publication change is ignored',
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        await sleep(15_000);
        expect(await listResults(s, tripId)).toHaveLength(resultsBefore);
        expect(await notificationsOf(tripId)).toHaveLength(notificationsBefore);
        expect((await getPlan(s, tripId)).latest.overall).toBe(overallBefore);
      } finally {
        // A draft left open by this step is discarded (the rules suites start clean too).
        await discardOpenDraft(st).catch((e: unknown) =>
          console.error(`[T038] draft discard failed: ${(e as Error).message}`),
        );
      }
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] Past trips: scope=past answers and does not list the upcoming trip; scope=upcoming lists it',
    async () => {
      expect(await listTripIds(s, 'upcoming')).toContain(tripId);
      expect(await listTripIds(s, 'past')).not.toContain(tripId);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    "[NFR-010] [CL-27] A trip that is not the caller's (unknown id) answers 404 on read, edit, delete and reminders",
    async () => {
      expect((await getPlanRaw(s, UNKNOWN_ID)).status).toBe(404);
      expect((await putPlanRaw(s, UNKNOWN_ID, 'x', input(), 1)).status).toBe(404);
      expect((await deletePlanRaw(s, UNKNOWN_ID, 1)).status).toBe(404);
      expect((await postDeadlineReminders(s, UNKNOWN_ID, ['0123456789ABCDEF'], 'unk')).status).toBe(
        404,
      );
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-164] [CL-19] Delete a trip: it and its results are removed',
    async () => {
      const view = await getPlan(s, tripId);
      const res = await deletePlanRaw(s, tripId, view.version);
      expect(res.status).toBe(204);
      trips.forget(tripId);
      expect((await getPlanRaw(s, tripId)).status).toBe(404);
      const results = await api(s.rt, 'GET', planPath(tripId, '/results'), { token: token(s) });
      expect(results.status).toBe(404);
    },
    STEP_TIMEOUT_MS,
  );
});
