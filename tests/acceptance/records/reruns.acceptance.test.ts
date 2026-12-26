import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  allDashItems,
  entriesOfSeries,
  fixedPet,
  getCalendar,
  getDashboard,
  getRecord,
  getSeries,
  listRecords,
  markDone,
  pace,
  patchRecord,
  plus,
  pollUntil,
  resetNotify,
  setStatus,
  shiftDate,
  startMain,
  todayOf,
  tracker,
  waitDashboard,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * Re-runs of earlier scenarios by slice 005 (T032): US-022 mark as deceased (003, FR-054, with FR-042 and FR-099 of
 * 004), US-031 items distinguishable (FR-084), US-032 detail panel opens the record (FR-086) and US-034 done creates
 * the record (FR-093). Opt-in: RUN_ACCEPTANCE=1.
 * US-022 uses the fixed cat "Mina": marked deceased, then REACTIVATED (never deleted: 0 Step Functions executions).
 * The afterAll reactivates her even when an assertion failed.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] re-runs acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)(
  're-runs of 003 and 004 scenarios by 005 (dev)',
  { timeout: 600_000 },
  () => {
    let s: PetsSuite;
    let t: Tracker;
    let rexId = '';
    let minaId = '';
    const today = todayOf();

    beforeAll(async () => {
      s = await startMain('r5r');
      await resetNotify(s);
      t = tracker(s);
      rexId = await fixedPet(s, 'Rex');
      minaId = await fixedPet(s, 'Mina');
    });
    afterAll(async () => {
      if (minaId !== '') await setStatus(s, minaId, 'active').catch(() => undefined);
      await t?.cleanup();
    });

    it('[US-022] [FR-054] [FR-042] [FR-099] mark Mina as deceased: no card and no item on the dashboard, her series and dose chain are cancelled, her records stay readable but read-only; reactivated, nothing comes back', async () => {
      const reminder = await t.reminderOk({
        petId: minaId,
        title: 'Rappel Mina',
        dueDate: plus(today, 3),
        leadDays: [0],
      });
      const rec = await t.createOk(minaId, {
        category: 'medication',
        medication: 'Cure Mina',
        dosageText: '1 comprimé le matin',
        schedule: { kind: 'times', times: ['08:00'] },
        start: today,
        end: { type: 'days', count: 5 },
      });
      const doseSeries = rec.course?.doseSeriesId ?? '';
      const before = await waitDashboard(
        s,
        (d) =>
          d.pets.some((p) => p.petId === minaId) &&
          allDashItems(d).some((i) => i.seriesId === reminder.series.seriesId),
        'Mina card and items on the dashboard',
      );
      expect(before.hasArchivedPets).toBeDefined();
      expect((await setStatus(s, minaId, 'deceased')).status).toBe(200);
      await pollUntil(
        'both series cancelled',
        async () => {
          const [a, b] = await Promise.all([
            getSeries(s, reminder.series.seriesId),
            getSeries(s, doseSeries),
          ]);
          return a.body.series.state === 'cancelled' && b.body.series.state === 'cancelled'
            ? true
            : undefined;
        },
        10_000,
        1_000,
      );
      expect(await entriesOfSeries(s, minaId, reminder.series.seriesId)).toEqual([]);
      expect(await entriesOfSeries(s, minaId, doseSeries)).toEqual([]);
      const after = await waitDashboard(
        s,
        (d) => !d.pets.some((p) => p.petId === minaId),
        'Mina has no card',
      );
      expect(allDashItems(after).some((i) => i.petId === minaId)).toBe(false);
      expect(after.hasArchivedPets).toBe(true);
      const cal = await getCalendar(s, today, plus(today, 10));
      expect(cal.body.items.some((i) => i.petId === minaId)).toBe(false);
      // Records stay readable, edits are refused (CL-01).
      const got = await getRecord(s, minaId, rec.recordId);
      expect(got.status).toBe(200);
      const edit = await patchRecord(s, minaId, rec.recordId, got.body.version, {
        category: 'medication',
        notes: 'refusé',
      });
      expect(edit.status).toBe(409);
      expect(edit.body.details?.reason).toBe('pet_not_active');
      expect((await listRecords(s, minaId)).status).toBe(200);
      // Reactivation restores nothing (CL-24).
      expect((await setStatus(s, minaId, 'active')).status).toBe(200);
      expect((await getSeries(s, doseSeries)).body.series.state).toBe('cancelled');
      expect((await getSeries(s, reminder.series.seriesId)).body.series.state).toBe('cancelled');
      const back = await getDashboard(s);
      expect(back.body.pets.some((p) => p.petId === minaId)).toBe(true);
    });

    it('[US-031] [FR-084] items are distinguishable: an appointment and a course of Rex show the pet colour, a category and their own kind', async () => {
      const date = plus(today, 9);
      const visit = await t.createOk(rexId, {
        category: 'visit',
        status: 'planned',
        date,
        time: '16:00',
        visitType: 'check_up',
        reason: 'Contrôle',
        reminder: { leadDays: [1] },
      });
      const course = await t.createOk(rexId, {
        category: 'medication',
        medication: 'Cure Rex',
        dosageText: '1 comprimé',
        schedule: { kind: 'times', times: ['08:00'] },
        start: date,
        end: { type: 'days', count: 1 },
      });
      const cal = await getCalendar(s, date, date);
      const appointment = cal.body.items.find(
        (i) => i.seriesId === visit.linkedReminders[0]?.seriesId,
      );
      const dose = cal.body.items.find((i) => i.seriesId === course.course?.doseSeriesId);
      expect(appointment).toMatchObject({
        kind: 'appointment',
        petId: rexId,
        category: 'appointment',
      });
      expect(dose).toMatchObject({ kind: 'dose', petId: rexId, category: 'medication' });
      for (const item of [appointment, dose]) {
        expect(typeof item?.petColour).toBe('number');
        expect(item?.petName).toBe('Rex');
        expect((item?.title ?? '').length).toBeGreaterThan(0);
      }
    });

    it('[US-032] [FR-086] the booster reminder created with a vaccination opens the vaccination record from the calendar', async () => {
      const dueDate = plus(today, 200);
      const rec = await t.createOk(rexId, {
        category: 'vaccination',
        date: plus(today, -7),
        valences: ['leptospirosis'],
        validUntil: dueDate,
        booster: { title: 'Rappel lepto', dueDate, leadDays: [7] },
      });
      const cal = await getCalendar(s, dueDate, dueDate);
      const item = cal.body.items.find((i) => i.seriesId === rec.linkedReminders[0]?.seriesId);
      const recordId = (item as { sourceRecordId?: string } | undefined)?.sourceRecordId;
      expect(recordId).toBe(rec.recordId);
      const opened = await getRecord(s, rexId, recordId ?? '');
      expect(opened.status).toBe(200);
      expect(opened.body.category).toBe('vaccination');
    });

    it('[US-034] [FR-093] done creates the record: the prefill carries pet, category and date; saved without recurrence, the record is in the timeline and the next occurrence stays 3 months after completion', async () => {
      const series = await t.reminderOk({
        petId: rexId,
        title: 'Vermifuge',
        category: 'antiparasitic',
        dueDate: plus(today, -2),
        recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
        repeatFrom: 'completion',
        leadDays: [],
      });
      const completedOn = plus(today, -1);
      await pace();
      const done = await markDone(s, series.current?.occurrenceId ?? '', completedOn);
      expect(done.status).toBe(200);
      expect(done.body.recordPrefill).toMatchObject({
        petId: rexId,
        category: 'antiparasitic',
        date: completedOn,
      });
      expect(done.body.next?.dueDate).toBe(shiftDate(completedOn, { months: 3 }));
      const rec = await t.createOk(rexId, {
        category: 'antiparasitic',
        date: completedOn,
        type: 'internal',
        product: done.body.recordPrefill?.title ?? 'Vermifuge',
        administeredBy: 'owner',
      });
      expect(rec.date).toBe(completedOn);
      expect(rec.linkedReminders).toEqual([]);
      const page = await pollUntil(
        'the record in the timeline',
        async () => {
          const res = await listRecords(s, rexId, { categories: 'antiparasitic', q: 'vermifuge' });
          return res.body.items.some((i) => i.recordId === rec.recordId) ? res.body : undefined;
        },
        10_000,
        1_000,
      );
      expect(page.items.find((i) => i.recordId === rec.recordId)?.date).toBe(completedOn);
    });
  },
);
