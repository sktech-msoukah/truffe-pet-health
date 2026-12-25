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
  markDone,
  mustCreate,
  newPet,
  normIssues,
  occurrenceAction,
  plus,
  remKey,
  resetNotify,
  setNotify,
  shiftDate,
  slotOf,
  startIsolated,
  subOf,
  sweepTest,
  todayOf,
  token,
  waitForNotifications,
  type ActionBody,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-034] [FR-092] [FR-093] [FR-094] [FR-095] [NFR-023] [NFR-034] Done, snooze, skip on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * Dates are relative to today in the owner's zone (the spec dates are examples). The snooze wake-up runs the sweep in
 * dev test mode. Creates: about 12 reminders, paced >= 3 s, 1 pet.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-034 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-034 acceptance (dev)', { timeout: 300_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  const today = todayOf();
  const monthly = { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } } as const;
  const quarterly = { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } } as const;

  beforeAll(async () => {
    s = await startIsolated('r34');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
  });
  afterAll(async () => {
    await setNotify(s, { timeZone: 'Europe/Paris' }).catch(() => undefined);
    await cleanupMain(s);
  });

  const stateOf = async (due: string): Promise<string | undefined> => {
    const created = await mustCreate(s, { petId: rexId, title: `State ${due}`, dueDate: due });
    return (await getOccurrence(s, created.current?.occurrenceId ?? '')).body.occurrence.state;
  };

  it('[FR-092] states: due in 3 days is due_soon, due today is due_today, 3 days ago is overdue', async () => {
    expect(await stateOf(plus(today, 3))).toBe('due_soon');
    expect(await stateOf(today)).toBe('due_today');
    expect(await stateOf(plus(today, -3))).toBe('overdue');
  });

  it('[FR-093] done creates the next occurrence from completion and a record prefill (repeat from completion)', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Vermifuge',
      category: 'antiparasitic',
      dueDate: plus(today, -2),
      recurrence: quarterly,
      repeatFrom: 'completion',
    });
    const completedOn = plus(today, -1);
    const res = await markDone(s, created.current?.occurrenceId ?? '', completedOn);
    expect(res.status).toBe(200);
    expect(res.body.occurrence.state).toBe('done');
    expect(res.body.next?.dueDate).toBe(shiftDate(completedOn, { months: 3 }));
    expect(res.body.recordPrefill).toMatchObject({
      category: 'antiparasitic',
      date: completedOn,
    });
  });

  it('[FR-093] done date in the future is refused: 400 date_in_future', async () => {
    const created = await mustCreate(s, { petId: rexId, title: 'Future done', dueDate: today });
    const res = await markDone(s, created.current?.occurrenceId ?? '', plus(today, 1));
    expect(res.status).toBe(400);
    expect(normIssues(res.body.details?.issues).map((i) => i.code)).toContain('date_in_future');
  });

  it('[FR-094] snooze keeps the due date and the overdue state, and no entry is planned before the wake-up', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Snoozed',
      dueDate: plus(today, -3),
      leadDays: [0],
    });
    const occId = created.current?.occurrenceId ?? '';
    const res = await occurrenceAction<ActionBody & ErrBody>(s, occId, 'POST', '/snooze', {
      preset: '3d',
    });
    expect(res.status).toBe(200);
    expect(res.body.occurrence.dueDate).toBe(plus(today, -3));
    expect(res.body.occurrence.state).toBe('overdue');
    expect(res.body.occurrence.snoozed).toBe(true);
    expect(res.body.occurrence.snoozedUntil).toBe(plus(today, 3));
    const entries = await entriesOfOccurrence(s.rt, subOf(s), occId);
    expect(entries.every((e) => (e.localDate ?? '') >= plus(today, 3))).toBe(true);
    expect(entries.some((e) => leadOfEntry(e) === 'S001' && e.localDate === plus(today, 3))).toBe(
      true,
    );
  });

  it('[FR-094] snooze wake-up (OQ-8): at the wake-up slot one reminder_snooze notification is created, once', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Wake me',
      dueDate: plus(today, -3),
      leadDays: [],
    });
    const occId = created.current?.occurrenceId ?? '';
    const snoozed = await occurrenceAction<ActionBody & ErrBody>(s, occId, 'POST', '/snooze', {
      preset: '3d',
    });
    expect(snoozed.status, JSON.stringify(snoozed.body)).toBe(200);
    const slot = slotOf(plus(today, 3), '09:00');
    const asOf = asOfSlot(slot);
    await sweepTest(s, [slot], asOf);
    const items = await waitForNotifications(
      s,
      (list) => list.some((n) => n.type === 'reminder_snooze' && n.params.occurrenceId === occId),
      'wake-up notification in the centre',
    );
    // The woken entry is `sent` and leaves the GSI2: the second pass has nothing to wait for (replay stays idempotent).
    await sweepTest(s, [slot], asOf, { waitGsi: false });
    const again = await waitForNotifications(s, () => true, 'centre read');
    expect(
      again.filter((n) => n.type === 'reminder_snooze' && n.params.occurrenceId === occId),
    ).toHaveLength(1);
    expect(items.length).toBeGreaterThan(0);
  });

  it('[FR-095] skip: the occurrence is skipped with its reason and the next one is scheduled from the due date', async () => {
    const due = plus(today, 2);
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Skippable',
      dueDate: due,
      recurrence: monthly,
    });
    const res = await occurrenceAction<ActionBody & ErrBody>(
      s,
      created.current?.occurrenceId ?? '',
      'POST',
      '/skip',
      { reason: 'traité chez le vétérinaire' },
    );
    expect(res.status).toBe(200);
    expect(res.body.occurrence.state).toBe('skipped');
    expect(res.body.occurrence.skipReason).toBe('traité chez le vétérinaire');
    expect(res.body.next?.dueDate).toBe(shiftDate(due, { months: 1 }));
  });

  it('[FR-093] [NFR-034] double tap on Done: the same key replays, another key on the closed occurrence conflicts, one next only', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Double tap',
      dueDate: today,
      recurrence: monthly,
    });
    const occId = created.current?.occurrenceId ?? '';
    const key = remKey(s, 'dbl');
    const first = await markDone(s, occId, undefined, key);
    expect(first.status).toBe(200);
    const replay = await markDone(s, occId, undefined, key);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotent-replay')).toBe('true');
    expect(replay.body.next?.occurrenceId).toBe(first.body.next?.occurrenceId);
    const other = await markDone(s, occId, undefined, remKey(s, 'dev2'));
    expect([409]).toContain(other.status);
    const series = await getSeries(s, created.series.seriesId);
    expect(series.body.history.filter((o) => o.state === 'done')).toHaveLength(1);
    expect(series.body.current?.seq).toBe(2);
  });

  it('[FR-093] [NFR-034] two devices at the same time: exactly one completion is recorded', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Two devices',
      dueDate: today,
      recurrence: monthly,
    });
    const occId = created.current?.occurrenceId ?? '';
    const [a, b] = await Promise.all([
      markDone(s, occId, undefined, remKey(s, 'devA')),
      markDone(s, occId, undefined, remKey(s, 'devB')),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses[0]).toBe(200);
    expect([409, 503]).toContain(statuses[1]);
    const series = await getSeries(s, created.series.seriesId);
    expect(series.body.history.filter((o) => o.state === 'done')).toHaveLength(1);
  });

  it('[FR-093] repeat from the due date: done 2 days late still schedules from the anchor', async () => {
    const due = plus(today, -3);
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'From due',
      dueDate: due,
      recurrence: quarterly,
      repeatFrom: 'due',
    });
    const res = await markDone(s, created.current?.occurrenceId ?? '', plus(today, -1));
    expect(res.status).toBe(200);
    expect(res.body.next?.dueDate).toBe(shiftDate(due, { months: 3 }));
  });

  it('[FR-092] [NFR-023] state at the day boundary in my zone: the calendar "today" and the state follow Pacific/Auckland', async () => {
    await setNotify(s, { timeZone: 'Pacific/Auckland' });
    const aucklandToday = todayOf('Pacific/Auckland');
    const cal = await getCalendar(s, aucklandToday, aucklandToday);
    expect(cal.body.today).toBe(aucklandToday);
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Auckland yesterday',
      dueDate: plus(aucklandToday, -1),
    });
    expect(
      (await getOccurrence(s, created.current?.occurrenceId ?? '')).body.occurrence.state,
    ).toBe('overdue');
    await setNotify(s, { timeZone: 'Europe/Paris' });
  });

  it('[FR-093] [FR-091] last occurrence done: no further occurrence and the reminder is ended', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Twice',
      dueDate: plus(today, -10),
      recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'after', count: 2 } },
    });
    const first = await markDone(s, created.current?.occurrenceId ?? '', plus(today, -9));
    expect(first.status).toBe(200);
    const second = await markDone(s, first.body.next?.occurrenceId ?? '', plus(today, -1));
    expect(second.status).toBe(200);
    expect(second.body.next ?? null).toBeNull();
    expect(second.body.series.state).toBe('ended');
    expect(await api(s.rt, 'GET', '/v1/reminders?state=ended', { token: token(s) })).toMatchObject({
      status: 200,
    });
  });
});
