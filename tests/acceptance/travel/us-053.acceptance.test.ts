import { CHECKLIST_ACTIONS, OVERALL_STATUSES } from '@truffe-pet-health/shared/api/travel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STEP_TIMEOUT_MS,
  assertDevTable,
  checkOk,
  createPlainDog,
  deletePetsQuietly,
  expectMatchesLocal,
  fixedPet,
  franceTo,
  instantOf,
  localEvaluate,
  localPetFacts,
  localRabies,
  parisToday,
  plus,
  seedContent,
  startMain,
  type PetsSuite,
  type TravelPet,
} from './helpers.ts';

/**
 * [US-053] [FR-161] [FR-162] [FR-163] [FR-166] Deadlines, legal basis and national notes, on dev (T038, run in T044;
 * CL-28). Opt-in: RUN_ACCEPTANCE=1. Main user and "Rex" reused; "Max" (no rabies record) created and deleted.
 * Sign-ups: 0. Relative dates (entry = today + 30 days). Quick checks only (about 6 of the 60 per hour); each answer is
 * compared with the local engine run on the same facts. The sentences themselves (FR and EN, forbidden wording) are unit
 * and component tests (CL-24): on dev the wire carries codes only, so the suite asserts codes, deadlines and sources.
 * Conditional on Rex's data (skipped, with the reason logged, when his facts do not produce the situation): legacy
 * passport after the cut-off and "rabies ends during the stay". "National note" for a category 1 dog is the reference
 * case `nat-fr-category-1-note` through the service (the dev main user has no category 1 dog).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T038] US-053 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)(
  'US-053 deadlines, legal basis and notes acceptance (dev)',
  { timeout: 600_000 },
  () => {
    let s: PetsSuite;
    let rexId = '';
    let max: TravelPet | undefined;
    const today = parisToday();
    const entry = plus(today, 30);
    const content = seedContent(today);

    beforeAll(async () => {
      s = await startMain('t10b');
      assertDevTable(s.rt);
      rexId = await fixedPet(s, 'Rex');
      max = await createPlainDog(s, 'Max');
    }, STEP_TIMEOUT_MS);

    afterAll(async () => {
      await deletePetsQuietly(s, max === undefined ? [] : [max]);
    });

    it(
      '[FR-161] Deadline for a missing rabies vaccination: the vaccinate-by date is the entry date minus the waiting days of the rules version',
      async () => {
        if (max === undefined) throw new Error('Max was not created.');
        const input = franceTo('ES', [max.petId], entry);
        const result = await checkOk(s, input);
        const waiting = content.rules['RULE-RAB-3'].params.waitingDays;
        const deadlines = (result.pets[0]?.items ?? []).flatMap((i) => i.deadlines);
        const by = deadlines.find((d) => d.kind === 'vaccinate_by');
        expect(by?.date).toBe(plus(entry, -waiting));
        expectMatchesLocal(
          result,
          localEvaluate({
            content,
            version: result.rules?.version ?? '2026.1',
            today,
            trip: input,
            pets: [await localPetFacts(s, max.petId, today)],
          }),
        );
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-161] [CL-13] Echinococcus deadline: the item carries the window opening and closing instants, which are also its params',
      async () => {
        const input = franceTo('IE', [rexId], entry, { entryTime: '10:00' });
        const result = await checkOk(s, input);
        const ech = result.pets[0]?.items.find((i) => i.item === 'echinococcus');
        expect(ech?.status).toBe('action_needed');
        const start = ech?.deadlines.find((d) => d.kind === 'window_start')?.at;
        const end = ech?.deadlines.find((d) => d.kind === 'window_end')?.at;
        expect(ech?.params.windowStart).toBe(start);
        expect(ech?.params.windowEnd).toBe(end);
        const zone = content.countryZones.IE ?? 'Europe/Dublin';
        const entryMs = instantOf(entry, '10:00', zone);
        const { minHours, maxHours } = content.rules['RULE-ECH-1'].params;
        expect(Date.parse(end ?? '')).toBe(entryMs - minHours * 3_600_000);
        expect(Date.parse(start ?? '')).toBe(entryMs - maxHours * 3_600_000);
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-162] Legal basis and freshness: every shown item names its rule, the version, the last-verified date and an official source',
      async () => {
        const result = await checkOk(s, franceTo('ES', [rexId], entry));
        const shown = result.pets
          .flatMap((p) => p.items)
          .filter((i) => i.status !== 'not_required');
        expect(shown.length).toBeGreaterThan(0);
        for (const item of shown) {
          expect(item.rule, item.item).toBeDefined();
          expect(item.rule?.code).toBe(item.ruleCode);
          expect(item.rule?.version).toBe(result.rules?.version);
          expect(item.rule?.citations.length ?? 0, item.item).toBeGreaterThan(0);
          expect(item.rule?.links.every((l) => l.url.startsWith('https://'))).toBe(true);
        }
        expect(result.rules?.lastVerifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-163] [CL-05] Wording: the overall result is one of the four words, actions are codes naming a vet step (never a product or dose) and nothing claims certainty',
      async () => {
        if (max === undefined) throw new Error('Max was not created.');
        const result = await checkOk(
          s,
          franceTo('IE', [rexId, max.petId], entry, { entryTime: '10:00' }),
        );
        expect(OVERALL_STATUSES).toContain(result.overall);
        for (const item of result.pets.flatMap((p) => p.items))
          for (const action of item.actions) expect(CHECKLIST_ACTIONS).toContain(action);
        expect(JSON.stringify(result).toLowerCase()).not.toMatch(
          /guaranteed|authorised|you can travel/,
        );
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-166] [CL-14] National notes of the destination only: a trip to Spain shows no note of another country',
      async () => {
        const result = await checkOk(s, franceTo('ES', [rexId], entry));
        expect(result.nationalNotes.every((n) => n.destination === 'ES')).toBe(true);
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-161] Legacy passport after the cut-off: the passport item fails with the "before" deadline (conditional on Rex holding a legacy-model passport)',
      async ({ skip }) => {
        const facts = await localPetFacts(s, rexId, today);
        const cutoff = content.rules['RULE-PSP-1'].params.legacyAcceptedUntil;
        const day = plus(cutoff, 1);
        const last = plus(today, 24 * 30);
        if (facts.passport?.model !== 'legacy-577-2013' || day <= today || day > last) {
          console.warn(
            '[T038] US-053 legacy passport skipped: Rex has no legacy passport or the cut-off is outside the horizon.',
          );
          skip();
          return;
        }
        const input = franceTo('ES', [rexId], day);
        const result = await checkOk(s, input);
        const passport = result.pets[0]?.items.find((i) => i.item === 'passport');
        expect(passport?.status).toBe('fail');
        expect(passport?.deadlines.find((d) => d.kind === 'passport_before')?.date).toBe(cutoff);
        expectMatchesLocal(
          result,
          localEvaluate({
            content,
            version: result.rules?.version ?? '2026.1',
            today,
            trip: input,
            pets: [facts],
          }),
        );
      },
      STEP_TIMEOUT_MS,
    );

    it(
      '[FR-161] Rabies ends during the stay: the item warns when the return is after the validity end (conditional on Rex having a valid rabies vaccination with an end date)',
      async ({ skip }) => {
        const facts = await localPetFacts(s, rexId, today);
        const rabies = localRabies(content, '2026.1', facts, entry, today);
        const end = rabies.validUntil;
        if (
          rabies.status !== 'valid' ||
          end === undefined ||
          end < entry ||
          end >= plus(entry, 300)
        ) {
          console.warn(
            '[T038] US-053 rabies-during-stay skipped: no valid rabies end date inside the window.',
          );
          skip();
          return;
        }
        const input = franceTo('ES', [rexId], entry, { returnDate: plus(end, 7) });
        const result = await checkOk(s, input);
        const items = result.pets[0]?.items ?? [];
        expect(items.some((i) => i.warning === 'rabies_expires_during_stay')).toBe(true);
        expectMatchesLocal(
          result,
          localEvaluate({
            content,
            version: result.rules?.version ?? '2026.1',
            today,
            trip: input,
            pets: [facts],
          }),
        );
      },
      STEP_TIMEOUT_MS,
    );
  },
);
