import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  P95_BUDGET_MS,
  allDashItems,
  api,
  fixedPet,
  getDashboard,
  isoWeekday,
  markDone,
  measureRoute,
  occurrenceAction,
  pace,
  plus,
  resetNotify,
  setNotify,
  startMain,
  todayOf,
  token,
  tracker,
  waitDashboard,
  type ActionBody,
  type DashItemBody,
  type ErrBody,
  type PetsSuite,
  type Tracker,
} from './helpers.ts';

/**
 * [US-018] [FR-042] [FR-043] [FR-044] One screen for what is due and overdue, on dev (T032). Opt-in: RUN_ACCEPTANCE=1.
 * Main user, pets "Rex" and "Max" (dogs) and "Mina" (cat): found or created, never deleted. Dates are relative to today
 * (CL-26). "Trips and pending imports" (FR-046, FR-047) belongs to 010 and 007; here the reserved fields stay absent.
 * Creates: about 8 reminders and 2 courses (paced >= 3 s), 0 sign-ups of its own, 0 pets when they already exist.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T032] US-018 acceptance skipped: set RUN_ACCEPTANCE=1.');

const DOSAGE = '1 comprimé matin et soir';
const monthly = { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } } as const;

describe.skipIf(!enabled)('US-018 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let t: Tracker;
  let rexId = '';
  let maxId = '';
  let minaId = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r5d');
    await resetNotify(s);
    t = tracker(s);
    rexId = await fixedPet(s, 'Rex');
    maxId = await fixedPet(s, 'Max');
    minaId = await fixedPet(s, 'Mina');
  });
  afterAll(async () => {
    await t?.cleanup();
    await resetNotify(s).catch(() => undefined);
  });

  const course = (start: string, days: number, times = ['08:00', '20:00']) => ({
    category: 'medication',
    medication: 'Amoxicilline',
    dosageText: DOSAGE,
    schedule: { kind: 'times', times },
    start,
    end: { type: 'days', count: days },
  });
  const item = (list: DashItemBody[], seriesId: string): DashItemBody | undefined =>
    list.find((i) => i.seriesId === seriesId);

  it('[FR-042] pet cards: 2 dogs and 1 cat each have a card with the rabies slot, the overdue count and at most 3 next items', async () => {
    const dash = await getDashboard(s);
    expect(dash.status).toBe(200);
    for (const petId of [rexId, maxId, minaId]) {
      const card = dash.body.pets.find((p) => p.petId === petId);
      expect(card, petId).toBeDefined();
      expect(card?.rabies.status).toBe('unknown');
      expect(card?.overdueCount).toBeGreaterThanOrEqual(0);
      expect(card?.next.length).toBeLessThanOrEqual(3);
    }
    const pets = await api<{ items: { petId: string; name: string; species: string }[] }>(
      s.rt,
      'GET',
      '/v1/pets',
      { token: token(s) },
    );
    const byId = new Map(pets.body.items.map((p) => [p.petId, p]));
    expect([byId.get(rexId)?.species, byId.get(maxId)?.species, byId.get(minaId)?.species]).toEqual(
      ['dog', 'dog', 'cat'],
    );
  });

  it('[FR-043] needs attention oldest first, and "Done" removes the item and schedules the next occurrence', async () => {
    const rex = await t.reminderOk({
      petId: rexId,
      title: 'Vermifuge Rex',
      category: 'antiparasitic',
      dueDate: plus(today, -1),
      recurrence: monthly,
      leadDays: [],
    });
    const mina = await t.reminderOk({
      petId: minaId,
      title: 'Antipuces Mina',
      category: 'antiparasitic',
      dueDate: today,
      leadDays: [],
    });
    const dash = await waitDashboard(
      s,
      (d) =>
        item(d.needsAttention, rex.series.seriesId) !== undefined &&
        item(d.needsAttention, mina.series.seriesId) !== undefined,
      'both reminders under Needs attention',
    );
    const order = dash.needsAttention.map((i) => i.seriesId);
    expect(order.indexOf(rex.series.seriesId)).toBeLessThan(order.indexOf(mina.series.seriesId));
    expect(item(dash.needsAttention, rex.series.seriesId)?.state).toBe('overdue');
    expect(item(dash.needsAttention, rex.series.seriesId)?.actions).toEqual(
      expect.arrayContaining(['done', 'snooze', 'open']),
    );
    await pace();
    const done = await markDone(s, rex.current?.occurrenceId ?? '', today);
    expect(done.status).toBe(200);
    expect(done.body.next?.dueDate).toBeDefined();
    await waitDashboard(
      s,
      (d) => item(d.needsAttention, rex.series.seriesId) === undefined,
      'Rex deworming leaves Needs attention',
    );
  });

  it('[FR-044] next 30 days: items grouped by ISO week starting on Monday, in order', async () => {
    const a = await t.reminderOk({
      petId: maxId,
      title: 'Dans 10 jours',
      dueDate: plus(today, 10),
      leadDays: [],
    });
    const b = await t.reminderOk({
      petId: maxId,
      title: 'Dans 20 jours',
      dueDate: plus(today, 20),
      leadDays: [],
    });
    const dash = await waitDashboard(
      s,
      (d) =>
        d.upcoming.some((w) => item(w.items, a.series.seriesId) !== undefined) &&
        d.upcoming.some((w) => item(w.items, b.series.seriesId) !== undefined),
      'both reminders in the next 30 days',
    );
    const starts = dash.upcoming.map((w) => w.weekStart);
    expect([...starts].sort()).toEqual(starts);
    for (const w of dash.upcoming) {
      expect(isoWeekday(w.weekStart)).toBe(1);
      for (const i of w.items) {
        expect(i.dueDate >= w.weekStart && i.dueDate <= plus(w.weekStart, 6)).toBe(true);
        expect(i.dueDate > dash.today).toBe(true);
      }
    }
  });

  it('[FR-043] snooze from the dashboard keeps the overdue item under Needs attention, marked snoozed until tomorrow (CL-16)', async () => {
    const c = await t.reminderOk({
      petId: rexId,
      title: 'Snooze depuis le tableau',
      dueDate: plus(today, -2),
      leadDays: [],
    });
    await waitDashboard(
      s,
      (d) => item(d.needsAttention, c.series.seriesId) !== undefined,
      'overdue item listed',
    );
    await pace();
    const res = await occurrenceAction<ActionBody & ErrBody>(
      s,
      c.current?.occurrenceId ?? '',
      'POST',
      '/snooze',
      { preset: '1d' },
    );
    expect(res.status).toBe(200);
    const dash = await waitDashboard(
      s,
      (d) => item(d.needsAttention, c.series.seriesId)?.snoozedUntil === plus(today, 1),
      'item snoozed until tomorrow, still listed',
    );
    expect(item(dash.needsAttention, c.series.seriesId)?.state).toBe('overdue');
  });

  it('[FR-043] [FR-071] today doses are listed with Given and Skipped; unrecorded doses of earlier days are not (CL-16)', async () => {
    const rec = await t.createOk(rexId, course(plus(today, -1), 3, ['00:30', '23:30']));
    const seriesId = rec.course?.doseSeriesId ?? '';
    expect(seriesId).not.toBe('');
    const dash = await waitDashboard(
      s,
      (d) => d.needsAttention.filter((i) => i.seriesId === seriesId).length >= 2,
      "today's two doses under Needs attention",
    );
    const doses = dash.needsAttention.filter((i) => i.seriesId === seriesId);
    expect(doses).toHaveLength(2);
    for (const d of doses) {
      expect(d.kind).toBe('dose');
      expect(d.dueDate).toBe(today);
      expect(d.dosageText).toBe(DOSAGE);
      expect(d.actions).toEqual(expect.arrayContaining(['given', 'skipped']));
    }
    expect(dash.needsAttention.some((i) => i.seriesId === seriesId && i.dueDate < today)).toBe(
      false,
    );
  });

  it('[FR-042] [FR-044] a twice-daily 10-day course is one upcoming item on the card and once per week in the 30-day list (CL-16)', async () => {
    const rec = await t.createOk(maxId, course(plus(today, 1), 10));
    const seriesId = rec.course?.doseSeriesId ?? '';
    const dash = await waitDashboard(
      s,
      (d) => d.upcoming.some((w) => item(w.items, seriesId) !== undefined),
      'course in the 30-day list',
    );
    const card = dash.pets.find((p) => p.petId === maxId);
    expect(card?.next.filter((i) => i.seriesId === seriesId)).toHaveLength(1);
    expect(card?.next.find((i) => i.seriesId === seriesId)?.kind).toBe('course');
    const weeks = dash.upcoming.flatMap((w) => w.items.filter((i) => i.seriesId === seriesId));
    for (const w of dash.upcoming)
      expect(w.items.filter((i) => i.seriesId === seriesId).length).toBeLessThanOrEqual(1);
    expect(weeks.every((i) => i.kind === 'course')).toBe(true);
    expect(weeks.reduce((n, i) => n + (i.doseCount ?? 0), 0)).toBe(20);
  });

  it('[FR-043] [FR-077] a planned appointment is listed on the dashboard with its Open action', async () => {
    const rec = await t.createOk(minaId, {
      category: 'visit',
      status: 'planned',
      date: plus(today, 12),
      time: '10:30',
      visitType: 'check_up',
      reason: 'Contrôle annuel',
      reminder: { leadDays: [1] },
    });
    const dash = await waitDashboard(
      s,
      (d) => allDashItems(d).some((i) => i.recordId === rec.recordId),
      'appointment on the dashboard',
    );
    const found = allDashItems(dash).find((i) => i.recordId === rec.recordId);
    expect(found?.kind).toBe('appointment');
    expect(found?.actions).toContain('open');
  });

  it('[FR-046] [FR-047] the reserved trips and imports fields are absent in 005 (CL-17)', async () => {
    const dash = await getDashboard(s);
    expect(dash.status).toBe(200);
    expect(dash.body.trips).toBeUndefined();
    expect(dash.body.imports).toBeUndefined();
  });

  it('[NFR-001] SC-005-003: GET /v1/dashboard p95 stays within the budget with 3 pets and 2 courses (timings recorded)', async () => {
    const { p95 } = await measureRoute('GET /v1/dashboard', () => getDashboard(s));
    expect(p95).toBeLessThanOrEqual(P95_BUDGET_MS);
  });

  it('[FR-044] [NFR-023] week grouping in my zone: Pacific/Auckland weeks start on Monday and today is the local date (CL-16)', async () => {
    try {
      await setNotify(s, { timeZone: 'Pacific/Auckland' });
      const dash = await getDashboard(s);
      expect(dash.status).toBe(200);
      expect(dash.body.today).toBe(todayOf('Pacific/Auckland'));
      for (const w of dash.body.upcoming) expect(isoWeekday(w.weekStart)).toBe(1);
    } finally {
      await resetNotify(s);
    }
  });
});
