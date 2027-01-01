import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STEP_TIMEOUT_MS,
  UNKNOWN_ID,
  assertDevTable,
  checkOk,
  createPlainDog,
  deletePetsQuietly,
  deleteRecordQuietly,
  entryAhead,
  expectMatchesLocal,
  fakeIds,
  fixedPet,
  franceTo,
  getCoverage,
  instantOf,
  listTripIds,
  localEvaluate,
  localPetFacts,
  nextSpringForward,
  parisToday,
  plus,
  projectApi,
  quickCheck,
  seedContent,
  startMain,
  tracker,
  wallOf,
  type PetsSuite,
  type Tracker,
  type TravelPet,
} from './helpers.ts';
import { TravelCoverageSchema } from '@truffe-pet-health/shared/api/travel';

/**
 * [US-052] [FR-158] [FR-159] [FR-160] [FR-165] [FR-167] Per-pet travel checklist, on dev (T038, run in T044; CL-28).
 * Opt-in: RUN_ACCEPTANCE=1. Main user and pet "Rex" (reused, never deleted); "Max" (no rabies record) is created and
 * deleted. Sign-ups: 0 (reuses the shared main user; `startMain` signs up only if no earlier suite left one). Every date
 * is relative to the run (entry = today + 30 days). Each answer is compared with the local engine run on the same
 * facts. Quick checks only: nothing is saved. Checks spent: about 12 of the 60 per hour.
 * Depth-only (reference cases through the service, CL-04): cat to Ireland, 6 pets, young animal, rules unavailable, the
 * literal 2026 values. Foreign-account 404 is the cross-account suite (T036); here an unknown pet id answers 404.
 * Echinococcus scenarios (US-052 dev notes, SC-m4): "Treatment outside the window" records a vet treatment 22 hours
 * before an entry set 3 hours after the run; "Owner-administered" records an owner treatment inside the window. Each
 * treatment is deleted right after its check, so the next scenario does not see it; the tracker deletes any left over.
 * Creates: 2 treatment records (deleted), pet "Max" (deleted).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T038] US-052 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-052 travel checklist acceptance (dev)', { timeout: 900_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  let max: TravelPet | undefined;
  let t: Tracker | undefined;
  const today = parisToday();
  const entry = plus(today, 30);
  const content = seedContent(today);

  beforeAll(async () => {
    s = await startMain('t10a');
    assertDevTable(s.rt);
    rexId = await fixedPet(s, 'Rex');
    max = await createPlainDog(s, 'Max');
    t = tracker(s);
  }, STEP_TIMEOUT_MS);

  afterAll(async () => {
    await t?.cleanup();
    await deletePetsQuietly(s, max === undefined ? [] : [max]);
  });

  const localFor = async (
    petIds: string[],
    input: ReturnType<typeof franceTo>,
    version: string,
  ): Promise<ReturnType<typeof localEvaluate>> =>
    localEvaluate({
      content,
      version,
      today,
      trip: input,
      pets: await Promise.all(petIds.map((id) => localPetFacts(s, id, today))),
    });

  it(
    '[FR-158] [FR-159] coverage of the published rules version: origins, destinations and the not-covered link',
    async () => {
      const res = await getCoverage(s);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const cov = TravelCoverageSchema.parse(res.body);
      if (cov.status !== 'available')
        throw new Error('Rules are not published on dev (T044 precondition).');
      const codes = cov.destinations.map((d) => d.code);
      expect(codes).toEqual(expect.arrayContaining(['ES', 'IE', 'NO']));
      expect(cov.origins).toEqual(expect.arrayContaining(['FR', 'FI']));
      expect(cov.maxAnimals).toBeGreaterThanOrEqual(1);
      expect(cov.notCoveredLink.url).toMatch(/^https:\/\//);
      expect(cov.rules.version).toMatch(/^[0-9]{4}\.[0-9]{1,4}$/);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-158] [FR-160] Ready for Spain: no echinococcus item, the answer equals the local engine run on the same facts',
    async () => {
      const input = franceTo('ES', [rexId], entry, { returnDate: plus(entry, 16) });
      const result = await checkOk(s, input);
      expect(result.pets).toHaveLength(1);
      expect(
        result.pets[0]?.items.some((i) => i.item === 'echinococcus' && i.status !== 'not_required'),
      ).toBe(false);
      expect(result.rules?.version).toMatch(/^[0-9]{4}\.[0-9]{1,4}$/);
      expectMatchesLocal(result, await localFor([rexId], input, result.rules?.version ?? '2026.1'));
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-160] [FR-167] Ireland needs echinococcus treatment: the item is "action needed" with the window computed in real hours (entry - 120 h to entry - 24 h), as the local engine',
    async () => {
      const input = franceTo('IE', [rexId], entry, { entryTime: '10:00' });
      const result = await checkOk(s, input);
      const zone = content.countryZones.IE;
      expect(result.entry?.zone).toBe(zone);
      const entryMs = instantOf(entry, '10:00', zone ?? 'Europe/Dublin');
      expect(Date.parse(result.entry?.at ?? '')).toBe(entryMs);
      const ech = result.pets[0]?.items.find((i) => i.item === 'echinococcus');
      expect(ech?.status).toBe('action_needed');
      const { minHours, maxHours } = content.rules['RULE-ECH-1'].params;
      const start = ech?.deadlines.find((d) => d.kind === 'window_start')?.at;
      const end = ech?.deadlines.find((d) => d.kind === 'window_end')?.at;
      expect(Date.parse(start ?? '')).toBe(entryMs - maxHours * 3_600_000);
      expect(Date.parse(end ?? '')).toBe(entryMs - minHours * 3_600_000);
      expectMatchesLocal(result, await localFor([rexId], input, result.rules?.version ?? '2026.1'));
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-160] Treatment outside the window: a vet treatment given 22 hours before the entry is "fail" (minimum 24 hours), as the local engine',
    async () => {
      if (t === undefined) throw new Error('The tracker was not created.');
      const zone = content.countryZones.IE ?? 'Europe/Dublin';
      const soon = entryAhead(3, zone);
      const given = wallOf(soon.ms - 22 * 3_600_000, zone);
      const input = franceTo('IE', [rexId], soon.date, { entryTime: soon.time });
      const rec = await t.createOk(rexId, {
        category: 'antiparasitic',
        type: 'echinococcus',
        administeredBy: 'vet',
        date: given.date,
        time: given.time,
        timeZone: zone,
        vetName: 'QA Vet',
        clinic: 'QA Clinic',
      });
      try {
        const result = await checkOk(s, input);
        const ech = result.pets[0]?.items.find((i) => i.item === 'echinococcus');
        expect(ech?.status).toBe('fail');
        expectMatchesLocal(
          result,
          await localFor([rexId], input, result.rules?.version ?? '2026.1'),
        );
      } finally {
        await deleteRecordQuietly(s, rexId, rec.recordId);
      }
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-069] [FR-160] Owner-administered: an echinococcus treatment recorded as given by the owner, inside the window, is not counted: the item stays "action needed", as the local engine',
    async () => {
      if (t === undefined) throw new Error('The tracker was not created.');
      const zone = content.countryZones.IE ?? 'Europe/Dublin';
      const soon = entryAhead(30, zone);
      const given = entryAhead(-1, zone);
      const input = franceTo('IE', [rexId], soon.date, { entryTime: soon.time });
      const rec = await t.createOk(rexId, {
        category: 'antiparasitic',
        type: 'echinococcus',
        administeredBy: 'owner',
        date: given.date,
        time: given.time,
        timeZone: zone,
        vetName: 'QA Owner',
        clinic: 'QA Home',
      });
      try {
        const result = await checkOk(s, input);
        const ech = result.pets[0]?.items.find((i) => i.item === 'echinococcus');
        expect(ech?.status, 'the owner treatment is not counted').toBe('action_needed');
        expectMatchesLocal(
          result,
          await localFor([rexId], input, result.rules?.version ?? '2026.1'),
        );
      } finally {
        await deleteRecordQuietly(s, rexId, rec.recordId);
      }
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-158] Time required for echinococcus destinations: a dog trip to Ireland without an entry time is refused (400 entry_time_required) before the check runs',
    async () => {
      const res = await quickCheck(s, { ...franceTo('IE', [rexId], entry) });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(JSON.stringify(res.body)).toContain('entry_time_required');
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-160] Exempt when coming directly from a listed country: Finland to Norway has no echinococcus requirement, as the local engine',
    async () => {
      const input = { ...franceTo('NO', [rexId], entry), origin: 'FI' };
      const result = await checkOk(s, input);
      const ech = result.pets[0]?.items.find((i) => i.item === 'echinococcus');
      expect(ech === undefined || ech.status === 'not_required').toBe(true);
      expectMatchesLocal(result, await localFor([rexId], input, result.rules?.version ?? '2026.1'));
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-159] Destination not covered: the United States gives "not covered", the official link and no readiness result',
    async () => {
      const result = await checkOk(s, franceTo('US', [rexId], entry));
      expect(result.overall).toBe('not_covered');
      expect(result.notCoveredLink?.url).toMatch(/^https:\/\//);
      expect(result.pets).toHaveLength(0);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-160] Missing data: Max has no identification and no rabies record, so the rabies item is "cannot determine" and asks for the identification first (RULE-TRV-2), as the local engine',
    async () => {
      if (max === undefined) throw new Error('Max was not created.');
      const input = franceTo('ES', [max.petId], entry);
      const result = await checkOk(s, input);
      const items = result.pets[0]?.items ?? [];
      const rabies = items.find((i) => i.item === 'rabies_entry');
      expect(rabies?.status).toBe('cannot_determine');
      // Without an identification the engine answers add_identification only; add_vaccination and import_passport
      // come once the identification is known (rabies/evaluate.ts).
      expect(rabies?.actions).toEqual(['add_identification']);
      expectMatchesLocal(
        result,
        await localFor([max.petId], input, result.rules?.version ?? '2026.1'),
      );
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-167] [CL-06] A time that does not exist on the clock-change day in the destination zone is refused (400 nonexistent_local_time)',
    async () => {
      const day = nextSpringForward(today);
      const res = await quickCheck(s, { ...franceTo('IE', [rexId], day, { entryTime: '01:30' }) });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(JSON.stringify(res.body)).toContain('nonexistent_local_time');
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-167] DST: an entry the day after the clock change computes the window in real elapsed hours across the change',
    async () => {
      const day = plus(nextSpringForward(today), 1);
      const input = franceTo('IE', [rexId], day, { entryTime: '08:00' });
      const result = await checkOk(s, input);
      const zone = content.countryZones.IE ?? 'Europe/Dublin';
      const entryMs = instantOf(day, '08:00', zone);
      const ech = result.pets[0]?.items.find((i) => i.item === 'echinococcus');
      const start = Date.parse(ech?.deadlines.find((d) => d.kind === 'window_start')?.at ?? '');
      // 120 real hours before the entry, whatever the wall clock says on the change day.
      expect(start).toBe(entryMs - content.rules['RULE-ECH-1'].params.maxHours * 3_600_000);
      expectMatchesLocal(result, await localFor([rexId], input, result.rules?.version ?? '2026.1'));
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[FR-165] Quick check: the result is shown and no plan is added to the list',
    async () => {
      const before = await listTripIds(s, 'upcoming');
      await checkOk(s, franceTo('ES', [rexId], plus(entry, 1)));
      expect(await listTripIds(s, 'upcoming')).toEqual(before);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    "[CL-02] [NFR-010] At most 10 pets per trip (11 is refused) and a pet that is not the caller's answers 404 with nothing evaluated",
    async () => {
      const many = await quickCheck(s, { ...franceTo('ES', fakeIds(11), entry) });
      expect(many.status, JSON.stringify(many.body)).toBe(400);
      const unknown = await quickCheck(s, { ...franceTo('ES', [UNKNOWN_ID], entry) });
      expect(unknown.status).toBe(404);
    },
    STEP_TIMEOUT_MS,
  );

  it(
    '[CL-04] The rules version and the entry instant shown are those of the entry date (current version selected for a date within the horizon)',
    async () => {
      const input = franceTo('ES', [rexId], plus(today, 2));
      const result = await checkOk(s, input);
      expect(
        result.rules?.selection === 'effective' || result.rules?.selection === 'current_fallback',
      ).toBe(true);
      expect(projectApi(result).entryAt).toBe(
        new Date(instantOf(plus(today, 2), '12:00', content.countryZones.ES ?? 'Europe/Madrid'))
          .toISOString()
          .replace('.000Z', 'Z'),
      );
    },
    STEP_TIMEOUT_MS,
  );
});
