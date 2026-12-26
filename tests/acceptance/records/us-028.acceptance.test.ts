import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  entriesOfSeries,
  fixedPet,
  getCalendar,
  getSeries,
  leadOfEntry,
  listRecords,
  localNow,
  normIssues,
  patchRecord,
  plus,
  pollUntil,
  recordAction,
  resetNotify,
  slotOf,
  startMain,
  todayOf,
  token,
  tracker,
  type ErrBody,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * [US-028] [FR-075] [FR-076] [FR-077] Visits and appointments, on dev (T032). Opt-in: RUN_ACCEPTANCE=1.
 * Main user; pets "Mina" (cat) and "Rex" (dog): found or created, never deleted. Planned appointments create one
 * series each (paced >= 3 s). The appointment of the past ("Did this appointment take place?" on the dashboard)
 * cannot be created through the API (date_in_past), so the two answers are run on an appointment of today, which
 * "Complete" accepts from the appointment day (CL-10), and on the mocked network (T031). The email part of the
 * day-before reminder is [ENV-BLOCKED: OQ-1]: asserted up to the planned entry.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-028 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-028 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  let minaId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5p');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
    minaId = await fixedPet(s, 'Mina');
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  const planned = (date: string, time: string, over: Record<string, unknown> = {}) => ({
    category: 'visit',
    status: 'planned',
    date,
    time,
    visitType: 'check_up',
    reason: 'Contrôle annuel',
    vetName: 'Dr Martin',
    clinic: 'Clinique du Parc',
    reminder: { leadDays: [1] },
    ...over,
  });
  const codes = (body: ErrBody): string[] => normIssues(body.details?.issues).map((i) => i.code);
  const seriesOf = (rec: { linkedReminders: { seriesId: string }[] }): string =>
    rec.linkedReminders[0]?.seriesId ?? '';

  it("[FR-075] record a surgery: it appears in Mina's timeline", async () => {
    const rec = await t.createOk(minaId, {
      category: 'visit',
      status: 'completed',
      date: plus(today, -40),
      visitType: 'surgery',
      reason: 'stérilisation',
      vetName: 'Clinique du Parc',
    });
    expect(rec.status).toBe('completed');
    const page = await pollUntil(
      'the surgery in the timeline',
      async () => {
        const res = await listRecords(s, minaId, { categories: 'visit' });
        return res.body.items.some((i) => i.recordId === rec.recordId) ? res.body : undefined;
      },
      10_000,
      1_000,
    );
    expect(page.items.find((i) => i.recordId === rec.recordId)?.category).toBe('visit');
  });

  it('[FR-076] [ENV-BLOCKED: OQ-1] plan a check-up: it appears in the calendar and the day-before reminder is planned (email part up to the entry)', async () => {
    const date = plus(today, 14);
    const rec = await t.createOk(rexId, planned(date, '10:30'));
    expect(rec.status).toBe('planned');
    expect(rec.linkedReminders[0]).toMatchObject({ kind: 'appointment', managed: true });
    const cal = await getCalendar(s, date, date);
    const item = cal.body.items.find((i) => i.seriesId === seriesOf(rec));
    expect(item).toMatchObject({ kind: 'appointment', dueDate: date, dueTime: '10:30' });
    expect((item as { recordId?: string } | undefined)?.recordId).toBe(rec.recordId);
    const entries = await entriesOfSeries(s, rexId, seriesOf(rec));
    expect(entries.map(leadOfEntry)).toEqual(['L001']);
    expect(entries[0]?.localDate).toBe(plus(date, -1));
    expect(entries[0]?.slot).toBe(slotOf(plus(date, -1), '09:00'));
  });

  it('[FR-076] reschedule: the calendar item moves and its reminder is set for the day before the new date', async () => {
    const date = plus(today, 16);
    const rec = await t.createOk(rexId, planned(date, '10:30'));
    const moved = await patchRecord(s, rexId, rec.recordId, rec.version, {
      category: 'visit',
      date: plus(today, 17),
      time: '09:00',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const cal = await getCalendar(s, date, plus(today, 17));
    const items = cal.body.items.filter((i) => i.seriesId === seriesOf(rec));
    expect(items.map((i) => [i.dueDate, i.dueTime])).toEqual([[plus(today, 17), '09:00']]);
    const entries = await entriesOfSeries(s, rexId, seriesOf(rec));
    const pending = entries.filter((e) => e.status === 'pending');
    expect(pending.map((e) => e.localDate)).toEqual([plus(today, 16)]);
  });

  it('[FR-076] an appointment in the past is refused with date_in_past', async () => {
    const res = await t.create(rexId, planned(plus(today, -1), '10:00'));
    expect(res.status).toBe(400);
    expect(codes(res.body)).toContain('date_in_past');
  });

  it('[FR-075] a visit in the future is refused with date_in_future', async () => {
    const res = await t.create(rexId, {
      category: 'visit',
      status: 'completed',
      date: plus(today, 1),
      visitType: 'consultation',
    });
    expect(res.status).toBe(400);
    expect(codes(res.body)).toContain('date_in_future');
  });

  it('[FR-077] answering yes: a planned appointment of today becomes a completed visit and its reminder series ends; before the day it answers appointment_not_due', async () => {
    const future = await t.createOk(rexId, planned(plus(today, 25), '10:30'));
    const early = await recordAction(s, rexId, future.recordId, 'complete', future.version, {
      date: today,
      visitType: 'check_up',
    });
    expect(early.status).toBe(409);
    expect(early.body.details?.reason).toBe('appointment_not_due');
    const now = localNow();
    if (now.minutes > 23 * 60 + 30) return; // too close to midnight to plan a time later today
    const rec = await t.createOk(rexId, planned(today, '23:55', { reason: 'Vaccin du jour' }));
    const done = await recordAction(s, rexId, rec.recordId, 'complete', rec.version, {
      date: today,
      time: '23:55',
      visitType: 'check_up',
      reason: 'Vaccin du jour',
      vetName: 'Dr Martin',
      clinic: 'Clinique du Parc',
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.status).toBe('completed');
    expect(done.body.reason).toBe('Vaccin du jour');
    const series = await getSeries(s, seriesOf(rec));
    expect(series.body.series.state).not.toBe('active');
    const again = await recordAction(s, rexId, rec.recordId, 'complete', done.body.version, {
      date: today,
      visitType: 'check_up',
    });
    expect(again.status).toBe(409);
    expect(again.body.details?.reason).toBe('appointment_not_planned');
  });

  it('[FR-077] answering no: the appointment is cancelled, stays in the timeline as cancelled and leaves the calendar', async () => {
    const date = plus(today, 20);
    const rec = await t.createOk(rexId, planned(date, '11:00'));
    const res = await recordAction(s, rexId, rec.recordId, 'cancel', rec.version);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('cancelled');
    const series = await getSeries(s, seriesOf(rec));
    expect(series.body.series.state).toBe('cancelled');
    expect(await entriesOfSeries(s, rexId, seriesOf(rec))).toEqual([]);
    const cal = await getCalendar(s, date, date);
    expect(cal.body.items.some((i) => i.seriesId === seriesOf(rec))).toBe(false);
    const page = await listRecords(s, rexId, { categories: 'visit' });
    expect(page.body.items.find((i) => i.recordId === rec.recordId)?.status).toBe('cancelled');
  });

  it('[FR-076] [FR-086] calendar actions: an appointment is completed or cancelled through its record, not through the 004 done route (managed_by_record)', async () => {
    const date = plus(today, 22);
    const rec = await t.createOk(rexId, planned(date, '15:00'));
    const cal = await getCalendar(s, date, date);
    const item = cal.body.items.find((i) => i.seriesId === seriesOf(rec));
    expect(item?.kind).toBe('appointment');
    const res = await api<ErrBody>(s.rt, 'POST', `/v1/occurrences/${item?.occurrenceId}/done`, {
      token: token(s),
      headers: { 'idempotency-key': `acc5-${s.runId}-mbr-${Date.now().toString(36)}` },
    });
    expect(res.status).toBe(409);
    expect(res.body.details?.reason).toBe('managed_by_record');
  });
});
