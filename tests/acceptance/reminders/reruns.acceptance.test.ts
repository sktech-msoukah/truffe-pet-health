import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  PURGE_TIMEOUT_MS,
  api,
  asOfSlot,
  cleanupMain,
  cleanupSecond,
  createPet,
  deletePet,
  entriesOf,
  entriesOfOccurrence,
  getCalendar,
  getSeries,
  leadOfEntry,
  listNotifications,
  mailsAbout,
  mustCreate,
  newPet,
  plus,
  pollUntil,
  resetNotify,
  setNotify,
  setStatus,
  sleep,
  slotOf,
  startMain,
  startSecond,
  subOf,
  sweepTest,
  todayOf,
  token,
  userItems,
  waitForPurge,
  type PetsSuite,
  type SeriesDetailBody,
} from './helpers.ts';

/**
 * Re-runs of earlier scenarios by slice 004 (T036): US-022 deceased and delete (003, FR-054 FR-055 FR-099),
 * US-011 no more emails after deletion (002, FR-024) and US-008 reminder time in my zone (002, FR-017 FR-019).
 * Opt-in: RUN_ACCEPTANCE=1. The deletion uses a SECOND user (1 more Cognito email); the purge polls are bounded at
 * 15 minutes. Creates: about 8 reminders (paced >= 3 s), 3 pets.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] re-runs acceptance skipped: set RUN_ACCEPTANCE=1.');

const REVOKE_TIMEOUT_MS = 30_000;

describe.skipIf(!enabled)('re-runs of 002 and 003 scenarios (dev)', { timeout: 1_200_000 }, () => {
  let s: PetsSuite;
  let s2: PetsSuite | undefined;
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('rrr');
    await resetNotify(s);
  });
  afterAll(async () => {
    await resetNotify(s).catch(() => undefined);
    await cleanupMain(s);
    await cleanupSecond(s2);
  });

  it('[US-022] [FR-054] [FR-099] mark as deceased: reminders cancelled, nothing sent, hidden; reactivated they stay cancelled', async () => {
    const minaId = await newPet(s, 'Mina', 'cat');
    const series: SeriesDetailBody[] = [];
    for (const [i, title] of ['Mina A', 'Mina B', 'Mina C'].entries())
      series.push(
        await mustCreate(s, { petId: minaId, title, dueDate: plus(today, 3 + i), leadDays: [0] }),
      );
    const first = series[0]!;
    const slot = slotOf(plus(today, 3), '09:00');
    expect((await setStatus(s, minaId, 'deceased')).status).toBe(200);
    await pollUntil(
      'the three series are cancelled',
      async () => {
        const states = await Promise.all(series.map((c) => getSeries(s, c.series.seriesId)));
        return states.every((r) => r.body.series.state === 'cancelled') ? true : undefined;
      },
      10_000,
      1_000,
    );
    for (const c of series)
      expect(await entriesOfOccurrence(s.rt, subOf(s), c.current?.occurrenceId ?? '')).toEqual([]);
    const out = await sweepTest(s, [slot], asOfSlot(slot), { waitGsi: false });
    expect(mailsAbout(out.rendered, 'Mina A')).toHaveLength(0);
    await sleep(2_000);
    const list = (await listNotifications(s)).body.items;
    expect(list.some((n) => n.params.occurrenceId === first.current?.occurrenceId)).toBe(false);
    const cal = await getCalendar(s, plus(today, 0), plus(today, 10));
    expect(cal.body.items.some((i) => i.petId === minaId)).toBe(false);
    expect((await setStatus(s, minaId, 'active')).status).toBe(200);
    for (const c of series)
      expect((await getSeries(s, c.series.seriesId)).body.series.state).toBe('cancelled');
  });

  it('[US-008] [FR-017] [FR-019] reminder time in my zone: Dublin and 07:30 plan the entries at 07:30 Dublin time', async () => {
    await setNotify(s, { timeZone: 'Europe/Dublin', sendTime: '07:30' });
    const petId = await newPet(s, 'Dublin dog', 'dog');
    const due = plus(today, 6);
    const c = await mustCreate(s, {
      petId,
      title: 'Dublin reminder',
      dueDate: due,
      leadDays: [1, 0],
    });
    const entries = await entriesOfOccurrence(s.rt, subOf(s), c.current?.occurrenceId ?? '');
    for (const [lead, date] of [
      ['L001', plus(due, -1)],
      ['L000', due],
    ] as const) {
      const e = entries.find((x) => leadOfEntry(x) === lead);
      // `localTime` is stored only for a timed lead 0 (data-model 2.4); here the profile send time applies.
      expect(e?.localDate, lead).toBe(date);
      expect(e?.slot, lead).toBe(slotOf(date, '07:30', 'Europe/Dublin'));
    }
    await resetNotify(s);
  });

  it('[US-011] [FR-024] no more emails after deletion: with planned notifications, nothing is processed after the account is deleted', async () => {
    s2 = await startSecond('rr2');
    const petId = await newPet(s2, 'Ghost', 'dog');
    const due = plus(today, 3);
    const c = await mustCreate(s2, { petId, title: 'Ghost reminder', dueDate: due, leadDays: [0] });
    const slot = slotOf(due, '09:00');
    expect(
      (await entriesOfOccurrence(s2.rt, subOf(s2), c.current?.occurrenceId ?? '')).length,
    ).toBeGreaterThan(0);
    const res = await api(s2.rt, 'POST', '/v1/me/deletion', {
      token: token(s2),
      body: { password: s2.user.user.password, confirm: true },
    });
    expect(res.status).toBe(202);
    await pollUntil(
      'old access token refused (401)',
      async () =>
        (await api(s2!.rt, 'GET', '/v1/me/session', { token: token(s2!) })).status === 401
          ? true
          : undefined,
      REVOKE_TIMEOUT_MS,
      2_000,
    );
    const out = await sweepTest(s2, [slot], asOfSlot(slot), { waitGsi: false });
    expect(out.rendered).toHaveLength(0);
    await pollUntil(
      'USER partition of the deleted account is empty',
      async () => ((await userItems(s2!.rt, subOf(s2!))).length === 0 ? true : undefined),
      PURGE_TIMEOUT_MS,
      15_000,
    );
    expect(await entriesOf(s2.rt, subOf(s2))).toEqual([]);
  });

  it('[US-022] [FR-055] [FR-099] delete permanently: within 15 minutes no series, occurrence or planned notification of Rex remains', async () => {
    const created = await createPet(s, { name: 'Rex', species: 'dog' });
    expect(created.status).toBe(201);
    const rexId = created.body.pet.petId;
    await sleep(2_000);
    const a = await mustCreate(s, {
      petId: rexId,
      title: 'Rex A',
      dueDate: plus(today, 4),
      leadDays: [1, 0],
    });
    const b = await mustCreate(s, {
      petId: rexId,
      title: 'Rex B',
      dueDate: plus(today, 5),
      recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'never' } },
    });
    const done = await api(s.rt, 'POST', `/v1/occurrences/${b.current?.occurrenceId}/done`, {
      token: token(s),
      headers: { 'idempotency-key': `acc4-${s.runId}-rexdone-${Date.now().toString(36)}` },
    });
    expect(done.status).toBe(200);
    expect((await deletePet(s, rexId, 'Rex')).status).toBeLessThan(300);
    await waitForPurge(s, rexId, undefined);
    const left = (await entriesOf(s.rt, subOf(s))).filter((e) => e.SK.startsWith(`NE#${rexId}#`));
    expect(left).toEqual([]);
    for (const c of [a, b]) expect((await getSeries(s, c.series.seriesId)).status).toBe(404);
    const cal = await getCalendar(s, plus(today, 0), plus(today, 40));
    expect(cal.body.items.some((i) => i.petId === rexId)).toBe(false);
  });
});
