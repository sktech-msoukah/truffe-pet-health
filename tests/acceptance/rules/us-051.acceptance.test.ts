import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  STAFF_BOOTSTRAP_MESSAGE,
  UNKNOWN_PET_ID,
  api,
  assertDevTable,
  checkOf,
  chipNumber,
  codesOf,
  createFactsPet,
  deleteRecord,
  deletePets,
  ensureDevBaseline,
  getDashboard,
  getSeries,
  healthStatus,
  patchRecord,
  putIdentification,
  rabiesPath,
  rabiesRecord,
  readRabies,
  readRabiesRaw,
  setBirthDate,
  removeIdentification,
  staffBootstrapEnabled,
  startMain,
  startStaff,
  todayOf,
  token,
  tracker,
  useRulesEditorRole,
  type BackgroundPet,
  type DevBaseline,
  type PetsSuite,
  type RulesErr,
  type StaffSession,
  type Tracker,
} from './helpers.ts';
import { defaultBoosterLeadDays } from '@truffe-pet-health/shared/records/valences';

/**
 * [US-051] [FR-152] [FR-153] [FR-154] [FR-155] [FR-156] [FR-157] [NFR-010] [NFR-032] Rabies validity and until when,
 * on dev (T042, run in T048; CL-32). Opt-in: RUN_ACCEPTANCE=1 and ACCEPTANCE_STAFF_BOOTSTRAP=1 (the staff user also
 * publishes the dev baseline when nothing is published and is the "other account" of the cross-account 404).
 *
 * Every status date is passed explicitly with `?date=` (never beyond today + 5 years) so that the literal dates of the
 * Gherkin hold whatever the real today. Dates after today cannot be recorded (`date_in_future`), so the 2027 booster
 * scenarios are the engine's reference cases (CL-20), not this suite.
 * Budget: sign-ups 0 to 2 (the reused main user + the staff user; target 1), pets created and deleted here: 5 (A, B, C, D, E),
 * records: 10, one booster reminder (deleted), rules writes: 0 (1 publication only when dev has no baseline yet).
 */
const enabled = isAcceptanceEnabled();
const bootstrapped = staffBootstrapEnabled();
if (!enabled) console.warn('[T042] US-051 acceptance skipped: set RUN_ACCEPTANCE=1.');
else if (!bootstrapped)
  console.warn(`[T042] US-051 acceptance skipped: ${STAFF_BOOTSTRAP_MESSAGE}`);

describe.skipIf(!enabled || !bootstrapped)(
  'US-051 rabies validity acceptance (dev)',
  { timeout: 900_000 },
  () => {
    let s: PetsSuite;
    let staff: StaffSession;
    let t: Tracker;
    let baseline: DevBaseline;
    const pets: BackgroundPet[] = [];
    let a: BackgroundPet;
    let b: BackgroundPet;
    let c: BackgroundPet;
    let b0 = '';
    let b1 = '';
    let b1Version = 0;
    let cRecId = '';
    let cRecVersion = 0;

    beforeAll(async () => {
      s = await startMain('r9a');
      assertDevTable(s.rt);
      t = tracker(s);
      staff = await startStaff();
      await useRulesEditorRole(staff);
      baseline = await ensureDevBaseline(staff);

      a = await createFactsPet(s, {
        name: 'Acc9A',
        birthDate: { date: '2025-10-01' },
        identification: { type: 'microchip', number: chipNumber(s.runId, 1), date: '2026-01-10' },
      });
      pets.push(a);
      await t.createOk(a.petId, rabiesRecord('2026-03-01', '2027-02-28'));

      b = await createFactsPet(s, {
        name: 'Acc9B',
        birthDate: { date: '2025-10-01' },
        identification: { type: 'microchip', number: chipNumber(s.runId, 2), date: '2026-01-10' },
      });
      pets.push(b);
      const r0 = await t.createOk(b.petId, rabiesRecord('2026-01-05', '2027-01-04'));
      const r1 = await t.createOk(b.petId, rabiesRecord('2026-03-01', '2027-02-28'));
      b0 = r0.recordId;
      b1 = r1.recordId;
      b1Version = r1.version;

      c = await createFactsPet(s, {
        name: 'Acc9C',
        birthDate: { date: '2008-05-01' },
        identification: { type: 'tattoo', number: `TAT${s.runId}`, date: '2012-05-01' },
      });
      pets.push(c);
    });

    afterAll(async () => {
      await t?.cleanup();
      await deletePets(s, pets);
    });

    describe('[FR-152] [FR-153] [FR-154] the Background (Rex-like dog born 2025-10-01, chip 2026-01-10)', () => {
      it('Valid after the 21-day wait: not yet valid on 2026-03-21, valid until 28/02/2027 with 92 days left on 2026-11-28, explanation, legal basis and DISC-4', async () => {
        const early = await readRabies(s, a.petId, '2026-03-21');
        expect(early.status).toBe('not_yet_valid');
        expect(early.validFrom).toBe('2026-03-22');
        expect(early.rules?.selection).toBe(
          '2026-03-21' < baseline.effectiveFrom ? 'current_fallback' : 'effective',
        );

        const st = await readRabies(s, a.petId, '2026-11-28');
        expect(st).toMatchObject({
          status: 'valid',
          validFrom: '2026-03-22',
          validUntil: '2027-02-28',
          daysLeft: 92,
          missing: [],
        });
        for (const code of ['RULE-ID-1', 'RULE-RAB-1', 'RULE-RAB-2', 'RULE-RAB-3', 'RULE-RAB-5']) {
          expect(checkOf(st, code)?.status, code).toBe('pass');
        }
        expect(checkOf(st, 'RULE-RAB-2')?.params).toMatchObject({ ageWeeks: 21 });
        expect(checkOf(st, 'RULE-RAB-3')?.params).toMatchObject({ waitingDays: 21 });
        expect(st.classification).toMatchObject({ value: 'primary', source: 'computed' });
        expect(st.rules).not.toBeNull();
        expect(st.rules?.version).toBeDefined();
        expect(st.rules?.legalBasis.length).toBeGreaterThan(0);
        expect(st.rules).toHaveProperty('lastVerifiedOn');
      });

      it('Expired with the end date and the status for a chosen date: 0 days left on 2027-02-28, "expired on 28/02/2027" on 2027-03-01 and 2027-03-10 with the rules version shown', async () => {
        const last = await readRabies(s, a.petId, '2027-02-28');
        expect(last).toMatchObject({ status: 'valid', validUntil: '2027-02-28', daysLeft: 0 });
        for (const date of ['2027-03-01', '2027-03-10']) {
          const st = await readRabies(s, a.petId, date);
          expect(st.status, date).toBe('expired');
          expect(st.endedOn, date).toBe('2027-02-28');
          expect(st.rules?.version, date).toBeDefined();
        }
      });

      it('Approximate birth date: the age check is "to verify"', async () => {
        await setBirthDate(s, a.petId, { month: '2025-10', approximate: true });
        const st = await readRabies(s, a.petId, '2026-11-28');
        expect(st.status).toBe('valid');
        expect(st.toVerify).toContain('RULE-RAB-2');
        expect(checkOf(st, 'RULE-RAB-2')?.status).toBe('to_verify');
      });

      it('Too young: born 2026-01-01 and vaccinated 2026-03-01 is "invalid: under 12 weeks (RULE-RAB-2)"', async () => {
        await setBirthDate(s, a.petId, { date: '2026-01-01' });
        const st = await readRabies(s, a.petId, '2026-11-28');
        expect(st.status).toBe('invalid');
        expect(st.failedRule).toBe('RULE-RAB-2');
        expect(checkOf(st, 'RULE-RAB-2')?.params).toMatchObject({ ageDays: 59, minAgeDays: 84 });
        await setBirthDate(s, a.petId, { date: '2025-10-01' });
        expect((await readRabies(s, a.petId, '2026-11-28')).status).toBe('valid');
      });

      it('Recompute and vaccination before chip [FR-157]: correcting the chip date to 2026-03-05 gives "invalid (RULE-RAB-1)" on the next read, correcting it back restores validity', async () => {
        await putIdentification(s, a.petId, {
          type: 'microchip',
          number: a.chip,
          date: '2026-03-05',
        });
        const bad = await readRabies(s, a.petId, '2026-11-28');
        expect(bad.status).toBe('invalid');
        expect(bad.failedRule).toBe('RULE-RAB-1');
        expect(bad.actions).toContain('discuss_with_vet');
        await putIdentification(s, a.petId, {
          type: 'microchip',
          number: a.chip,
          date: '2026-01-10',
        });
        const ok = await readRabies(s, a.petId, '2026-11-28');
        expect(ok).toMatchObject({ status: 'valid', validUntil: '2027-02-28', daysLeft: 92 });
      });

      it('Dashboard card and health status carry the same rabies slot as the status of today (link to the explanation)', async () => {
        const today = await readRabies(s, a.petId);
        const dash = await getDashboard(s);
        expect(dash.status).toBe(200);
        const card = dash.body.pets.find((p) => p.petId === a.petId);
        expect(card, 'dashboard card of the pet').toBeDefined();
        const slot = card?.rabies as { status: string; validUntil?: string; rulesVersion?: string };
        expect(slot.status).toBe(today.status);
        if (today.validUntil !== undefined) expect(slot.validUntil).toBe(today.validUntil);
        if (today.rules !== null) expect(slot.rulesVersion).toBe(today.rules.version);
        const health = await healthStatus(s, a.petId);
        expect(health.status).toBe(200);
        expect(health.body.rabies.status).toBe(today.status);
      });
    });

    describe('[FR-153] several vaccinations', () => {
      it('Vaccination before the chip alone is "invalid (RULE-RAB-1)"', async () => {
        const st = await readRabies(s, b.petId, '2026-02-15');
        expect(st.status).toBe('invalid');
        expect(st.failedRule).toBe('RULE-RAB-1');
        expect(st.actions).toContain('discuss_with_vet');
      });

      it('A later valid vaccination after an invalid one: the 2026-01-05 vaccination "does not count", the status is valid until 28/02/2027 (92 days) on 2026-11-28', async () => {
        const st = await readRabies(s, b.petId, '2026-11-28');
        expect(st).toMatchObject({ status: 'valid', validUntil: '2027-02-28', daysLeft: 92 });
        expect(st.vaccinationId).toBe(b1);
        const early = checkOf(st, 'RULE-RAB-1', b0);
        expect(early?.status).toBe('fail');
        expect(early?.counts).toBe(false);
        expect(checkOf(st, 'RULE-RAB-1', b1)?.status).toBe('pass');
      });

      it('Vet-written valid-from differs: both dates are shown and 25/03/2026 is used', async () => {
        const res = await patchRecord(s, b.petId, b1, b1Version, {
          category: 'vaccination',
          validFrom: '2026-03-25',
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        b1Version = res.body.version;
        const st = await readRabies(s, b.petId, '2026-03-23');
        expect(st).toMatchObject({
          status: 'not_yet_valid',
          validFrom: '2026-03-25',
          computedValidFrom: '2026-03-22',
          vetValidFrom: '2026-03-25',
        });
      });

      it('Classification set by you [FR-063]: the explanation names the user as the source', async () => {
        const res = await patchRecord(s, b.petId, b1, b1Version, {
          category: 'vaccination',
          rabiesClassification: 'primary_single',
        });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        b1Version = res.body.version;
        const st = await readRabies(s, b.petId, '2026-11-28');
        // As built: the engine reports every primary class as 'primary' (rules-engine rabies/chain.ts), source stays 'user'.
        expect(st.classification).toMatchObject({ value: 'primary', source: 'user' });
      });
    });

    describe('[FR-153] booster chain (past dates only: the 2027 dates of the Gherkin shifted one year back)', () => {
      const seedChain = async (
        name: string,
        runIndex: number,
        boosterDate: string,
        validUntil: string,
      ) => {
        const pet = await createFactsPet(s, {
          name,
          birthDate: { date: '2024-06-01' },
          identification: {
            type: 'microchip',
            number: chipNumber(s.runId, runIndex),
            date: '2025-01-10',
          },
        });
        pets.push(pet);
        await t.createOk(pet.petId, rabiesRecord('2025-03-01', '2026-02-28'));
        await t.createOk(pet.petId, rabiesRecord(boosterDate, validUntil));
        return pet;
      };

      it('Booster on time keeps validity: booster on 2026-02-20 valid until 2027-02-20, "valid" on 2026-02-21 with no waiting period', async () => {
        const d = await seedChain('Acc9D', 4, '2026-02-20', '2027-02-20');
        const st = await readRabies(s, d.petId, '2026-02-21');
        expect(st.status).toBe('valid');
        expect(st.validUntil).toBe('2027-02-20');
      });

      it('Late booster restarts the wait: booster on 2026-03-05 instead, "expired" on 2026-03-01 to 2026-03-04 then "not yet valid, valid from 26/03/2026"', async () => {
        const e = await seedChain('Acc9E', 5, '2026-03-05', '2027-03-04');
        for (const date of ['2026-03-01', '2026-03-04']) {
          const st = await readRabies(s, e.petId, date);
          expect(st.status, date).toBe('expired');
        }
        for (const date of ['2026-03-05', '2026-03-25']) {
          const st = await readRabies(s, e.petId, date);
          expect(st.status, date).toBe('not_yet_valid');
          expect(st.validFrom, date).toBe('2026-03-26');
        }
      });
    });

    describe('[FR-152] [FR-153] [FR-155] [FR-156] identification and missing data', () => {
      it('Tattoo after the cut-off: "invalid: identification not accepted (RULE-ID-1)"', async () => {
        const rec = await t.createOk(c.petId, rabiesRecord('2026-03-01', '2027-02-28'));
        cRecId = rec.recordId;
        cRecVersion = rec.version;
        const st = await readRabies(s, c.petId, '2026-11-28');
        expect(st.status).toBe('invalid');
        expect(st.failedRule).toBe('RULE-ID-1');
        expect(checkOf(st, 'RULE-ID-1')?.status).toBe('fail');
      });

      it('No identification: "unknown" with the missing data "identification" and the action "Add the identification"', async () => {
        await removeIdentification(s, c.petId);
        const st = await readRabies(s, c.petId, '2026-11-28');
        expect(st.status).toBe('unknown');
        expect(st.missing).toContain('identification');
        expect(st.actions).toContain('add_identification');
      });

      it('No rabies vaccination: "unknown" with the actions "Add a vaccination" and "Import a passport"', async () => {
        await putIdentification(s, c.petId, {
          type: 'microchip',
          number: chipNumber(s.runId, 3),
          date: '2026-01-10',
        });
        const del = await deleteRecord(s, c.petId, cRecId, cRecVersion);
        expect(del.status).toBe(204);
        const st = await readRabies(s, c.petId, '2026-11-28');
        expect(st.status).toBe('unknown');
        expect(st.missing).toContain('rabies_vaccination');
        expect(st.actions).toEqual(expect.arrayContaining(['add_vaccination', 'import_passport']));
      });

      it('Missing valid-until: "unknown" with the prompt to enter it, no duration assumed', async () => {
        await t.createOk(c.petId, rabiesRecord('2026-03-01'));
        const st = await readRabies(s, c.petId, '2026-11-28');
        expect(st.status).toBe('unknown');
        expect(st.missing).toContain('valid_until');
        expect(st.actions).toContain('enter_valid_until');
        expect(st.validUntil).toBeUndefined();
        expect(checkOf(st, 'RULE-RAB-5')?.status).toBe('unknown');
      });

      it('Booster reminder proposed [FR-156]: the default lead times of a rabies vaccination are 60, 30 and 7 days and saving with them links a reminder with those lead times', async () => {
        expect(defaultBoosterLeadDays(['rabies'])).toEqual([60, 30, 7]);
        const today = todayOf();
        const addDays = (d: string, n: number): string => {
          const x = new Date(`${d}T12:00:00Z`);
          x.setUTCDate(x.getUTCDate() + n);
          return x.toISOString().slice(0, 10);
        };
        const dueDate = addDays(today, 330);
        const rec = await t.createOk(
          c.petId,
          rabiesRecord(addDays(today, -35), dueDate, {
            booster: { title: 'Rappel rage', dueDate, leadDays: [60, 30, 7] },
          }),
        );
        const seriesId = rec.linkedReminders[0]?.seriesId ?? '';
        expect(seriesId).not.toBe('');
        const series = await getSeries(s, seriesId);
        expect(series.status).toBe(200);
        expect(series.body.series.leadDays).toEqual([60, 30, 7]);
      });
    });

    describe('[NFR-010] access', () => {
      it("Another user's pet answers 404 (the staff account reads the owner's pet), and so does an unknown pet", async () => {
        const other = await api<RulesErr>(staff.s.rt, 'GET', rabiesPath(a.petId, '2026-11-28'), {
          token: token(staff.s),
        });
        expect(other.status).toBe(404);
        const unknown = await readRabiesRaw(s, UNKNOWN_PET_ID, '2026-11-28');
        expect(unknown.status).toBe(404);
      });

      it('A date before 2000-01-01 is refused with out_of_range (400); the upper bound is today + 5 years and is never probed here', async () => {
        const res = await readRabiesRaw(s, a.petId, '1999-12-31');
        expect(res.status).toBe(400);
        expect(codesOf(res.body as RulesErr)).toContain('out_of_range');
      });
    });
  },
);
