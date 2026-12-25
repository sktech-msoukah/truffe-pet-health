import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  api,
  asOfSlot,
  cleanupMain,
  entriesOfOccurrence,
  getCalendar,
  getOccurrence,
  getSeries,
  leadOfEntry,
  listNotifications,
  mailsAbout,
  markDone,
  mustCreate,
  newPet,
  occurrenceAction,
  plus,
  resetNotify,
  setNotify,
  shiftDate,
  sleep,
  slotOf,
  startIsolated,
  subOf,
  sweepTest,
  todayOf,
  token,
  waitForNotifications,
  type ErrBody,
  type PetsSuite,
  type SeriesDetailBody,
} from './helpers.ts';

/**
 * [US-035] [FR-096] [FR-097] [FR-098] Edit, cancel, delete and follow-ups on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * Follow-ups run the sweep in dev test mode (`asOf` = the planned slot, `onlySub`, `capture`). Creates: 7 reminders.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-035 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-035 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  const today = todayOf();
  const due = plus(today, 3);
  // Sweeping tests own distinct due days (one email marker per user and slot, FR-102): follow-ups +40, disabled +50, done early +60.
  const followDue = plus(today, 40);
  const monthly = { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } } as const;

  beforeAll(async () => {
    s = await startIsolated('r35');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
  });
  afterAll(async () => {
    await resetNotify(s).catch(() => undefined);
    await cleanupMain(s);
  });

  const second = (c: SeriesDetailBody): string => `${c.series.petId}.${c.series.seriesId}.000002`;
  const titlesOn = async (date: string): Promise<string[]> =>
    (await getCalendar(s, date, date)).body.items.map((i) => i.title);

  it('[FR-096] edit this and following: the second occurrence and later change, the first does not', async () => {
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Follow edit',
      dueDate: due,
      recurrence: monthly,
    });
    const res = await occurrenceAction<
      { series: { seriesId: string; splitFrom?: unknown } } & ErrBody
    >(s, second(c), 'PATCH', '', { scope: 'following', changes: { dueTime: '10:30' } });
    expect(res.status).toBe(200);
    expect(res.body.series.seriesId).not.toBe(c.series.seriesId);
    const first = await getOccurrence(s, c.current?.occurrenceId ?? '');
    expect(first.body.occurrence.dueTime ?? null).toBeNull();
    const later = (
      await getCalendar(s, shiftDate(due, { months: 1 }), shiftDate(due, { months: 1 }))
    ).body.items;
    expect(later.some((i) => i.dueTime === '10:30')).toBe(true);
    expect(await titlesOn(due)).toContain('Follow edit');
  });

  it('[FR-096] edit this occurrence only: only the second occurrence shows the new title', async () => {
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Plain title',
      dueDate: due,
      recurrence: monthly,
    });
    const res = await occurrenceAction(s, second(c), 'PATCH', '', {
      scope: 'this',
      changes: { title: 'Only this one' },
    });
    expect(res.status).toBe(200);
    expect(await titlesOn(shiftDate(due, { months: 1 }))).toContain('Only this one');
    expect(await titlesOn(shiftDate(due, { months: 2 }))).not.toContain('Only this one');
    expect(await titlesOn(shiftDate(due, { months: 2 }))).toContain('Plain title');
  });

  it('[FR-097] cancel: the series is cancelled, history kept, no planned entry remains', async () => {
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'To cancel',
      dueDate: due,
      leadDays: [1, 0],
    });
    const occId = c.current?.occurrenceId ?? '';
    expect((await entriesOfOccurrence(s.rt, subOf(s), occId)).length).toBeGreaterThan(0);
    const res = await api<SeriesDetailBody & ErrBody>(
      s.rt,
      'POST',
      `/v1/reminders/${c.series.seriesId}/cancel`,
      { token: token(s), headers: { 'if-match': `"v${c.series.version}"` } },
    );
    expect(res.status).toBe(200);
    expect(res.body.series.state).toBe('cancelled');
    expect(await entriesOfOccurrence(s.rt, subOf(s), occId)).toEqual([]);
  });

  it('[FR-097] delete: the series and its history disappear and nothing stays planned', async () => {
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'To delete',
      dueDate: due,
      leadDays: [0],
    });
    const occId = c.current?.occurrenceId ?? '';
    const res = await api(s.rt, 'DELETE', `/v1/reminders/${c.series.seriesId}`, {
      token: token(s),
      headers: { 'if-match': `"v${c.series.version}"` },
    });
    expect([204, 202]).toContain(res.status);
    expect((await getSeries(s, c.series.seriesId)).status).toBe(404);
    expect(await titlesOn(due)).not.toContain('To delete');
    expect(await entriesOfOccurrence(s.rt, subOf(s), occId, true)).toEqual([]);
  });

  it('[FR-098] overdue follow-ups: sent the day after and 7 days after, and there is nothing else planned', async () => {
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Follow me',
      dueDate: followDue,
      leadDays: [0],
    });
    const occId = c.current?.occurrenceId ?? '';
    const entries = await entriesOfOccurrence(s.rt, subOf(s), occId);
    expect(entries.map(leadOfEntry).sort()).toEqual(['F001', 'F007', 'L000']);
    expect(entries.find((e) => leadOfEntry(e) === 'F001')?.localDate).toBe(plus(followDue, 1));
    expect(entries.find((e) => leadOfEntry(e) === 'F007')?.localDate).toBe(plus(followDue, 7));
    for (const days of [1, 7]) {
      const slot = slotOf(plus(followDue, days), '09:00');
      const out = await sweepTest(s, [slot], asOfSlot(slot));
      expect(mailsAbout(out.rendered, 'Follow me')).toHaveLength(1);
    }
    const items = await waitForNotifications(
      s,
      (list) =>
        list.filter((n) => n.type === 'reminder_followup' && n.params.occurrenceId === occId)
          .length >= 2,
      'two follow-up notifications',
    );
    expect(items.filter((n) => n.type === 'reminder_followup')).toBeDefined();
  });

  it('[FR-098] follow-ups disabled: only the due-day notification is sent', async () => {
    await setNotify(s, { overdueFollowUps: false });
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'No follow-up',
      dueDate: plus(today, 50),
      leadDays: [0],
    });
    const occId = c.current?.occurrenceId ?? '';
    const dueSlot = slotOf(plus(today, 50), '09:00');
    expect(
      mailsAbout((await sweepTest(s, [dueSlot], asOfSlot(dueSlot))).rendered, 'No follow-up'),
    ).toHaveLength(1);
    const f1 = slotOf(plus(today, 51), '09:00');
    expect(
      mailsAbout((await sweepTest(s, [f1], asOfSlot(f1))).rendered, 'No follow-up'),
    ).toHaveLength(0);
    await sleep(2_000);
    const list = (await listNotifications(s)).body.items;
    expect(list.filter((n) => n.params.occurrenceId === occId).map((n) => n.type)).toEqual([
      'reminder',
    ]);
    await setNotify(s, { overdueFollowUps: true });
  });

  it('[FR-098] done before the follow-up: no follow-up is sent', async () => {
    const c = await mustCreate(s, {
      petId: rexId,
      title: 'Done early',
      dueDate: plus(today, 60),
      leadDays: [],
    });
    const occId = c.current?.occurrenceId ?? '';
    expect((await markDone(s, occId, today)).status).toBe(200);
    const slot = slotOf(plus(today, 61), '09:00');
    expect(
      mailsAbout(
        (await sweepTest(s, [slot], asOfSlot(slot), { waitGsi: false })).rendered,
        'Done early',
      ),
    ).toHaveLength(0);
    await sleep(2_000);
    const list = (await listNotifications(s)).body.items;
    expect(list.some((n) => n.params.occurrenceId === occId)).toBe(false);
  });
});
