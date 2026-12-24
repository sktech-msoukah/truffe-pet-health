import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  PreferencesSchema,
  api,
  cleanupMain,
  entriesOfOccurrence,
  getCalendar,
  getOccurrence,
  leadOfEntry,
  markDone,
  mustCreate,
  newPet,
  occurrenceAction,
  plus,
  resetNotify,
  setNotify,
  startMain,
  subOf,
  todayOf,
  token,
  type ActionBody,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-032] [FR-086] [FR-087] [FR-088] [FR-101] [FR-017] Acting on calendar items, dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * Pointer drag and drop is browser behaviour (T035); the keyboard path ("Reschedule" then a date) is the same API call.
 * Creates: 3 reminders (paced >= 3 s), 1 pet.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-032 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-032 acceptance (dev)', { timeout: 180_000 }, () => {
  let s: PetsSuite;
  let minaId = '';
  let apptOcc = '';
  const today = todayOf();
  const day = plus(today, 20);

  beforeAll(async () => {
    s = await startMain('r32');
    await resetNotify(s);
    minaId = await newPet(s, 'Mina', 'cat');
  });
  afterAll(async () => cleanupMain(s));

  it('[FR-086] detail panel: the actions Done, Snooze, Skip, Reschedule and Edit are offered', async () => {
    const created = await mustCreate(s, {
      petId: minaId,
      title: 'Deworming',
      category: 'antiparasitic',
      dueDate: plus(today, 10),
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
      leadDays: [1],
    });
    const occId = created.current?.occurrenceId ?? '';
    const res = await getOccurrence(s, occId);
    expect(res.status).toBe(200);
    expect(res.body.current).toBe(true);
    for (const action of ['done', 'snooze', 'skip', 'reschedule', 'edit'])
      expect(res.body.actions).toContain(action);
  });

  it('[FR-087] quick add: an appointment at 14:00 appears on its day in the calendar', async () => {
    const created = await mustCreate(s, {
      petId: minaId,
      title: 'Rendez-vous toilettage',
      category: 'appointment',
      dueDate: day,
      dueTime: '14:00',
      leadDays: [1, 0],
    });
    apptOcc = created.current?.occurrenceId ?? '';
    const cal = await getCalendar(s, day, day);
    const item = cal.body.items.find((i) => i.occurrenceId === apptOcc);
    expect(item?.dueDate).toBe(day);
    expect(item?.dueTime).toBe('14:00');
  });

  it('[FR-088] [FR-101] drag and drop and reminders follow: the date moves and the pending entries are re-planned', async () => {
    const before = await entriesOfOccurrence(s.rt, subOf(s), apptOcc);
    expect(before.map((e) => e.localDate).sort()).toContain(plus(day, -1));
    const res = await occurrenceAction<ActionBody & ErrBody>(s, apptOcc, 'POST', '/reschedule', {
      dueDate: plus(day, 1),
    });
    expect(res.status).toBe(200);
    expect(res.body.occurrence.dueDate).toBe(plus(day, 1));
    const after = await entriesOfOccurrence(s.rt, subOf(s), apptOcc);
    const lead = (l: string) => after.find((e) => leadOfEntry(e) === l);
    expect(lead('L001')?.localDate).toBe(day);
    expect(lead('L000')?.localDate).toBe(plus(day, 1));
    expect(lead('L000')?.localTime).toBe('14:00');
    expect(after.some((e) => e.localDate === plus(day, -1))).toBe(false);
  });

  it('[FR-088] keyboard alternative: "Reschedule" with a date picker value moves it as well', async () => {
    const res = await occurrenceAction<ActionBody & ErrBody>(s, apptOcc, 'POST', '/reschedule', {
      dueDate: plus(day, 2),
    });
    expect(res.status).toBe(200);
    expect(res.body.occurrence.dueDate).toBe(plus(day, 2));
  });

  it('[FR-088] done item refused by the server too: 409 RESOURCE_READ_ONLY occurrence_closed, nothing changes', async () => {
    const created = await mustCreate(s, {
      petId: minaId,
      title: 'One shot',
      category: 'other',
      dueDate: plus(today, 5),
    });
    const occId = created.current?.occurrenceId ?? '';
    expect((await markDone(s, occId)).status).toBe(200);
    const res = await api<ErrBody>(s.rt, 'POST', `/v1/occurrences/${occId}/reschedule`, {
      token: token(s),
      body: { dueDate: plus(today, 9) },
      headers: { 'if-match': `"v${(await getOccurrence(s, occId)).body.occurrence.version}"` },
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RESOURCE_READ_ONLY');
    expect(res.body.details).toMatchObject({ reason: 'occurrence_closed' });
    expect((await getOccurrence(s, occId)).body.occurrence.dueDate).toBe(plus(today, 5));
  });

  it('[FR-087] [FR-017] quick add uses my defaults: the preferences hold the default lead times 7 and 0', async () => {
    await setNotify(s, { defaultLeadDays: [7, 0], timeZone: 'Europe/Paris' });
    const prefs = PreferencesSchema.parse(
      (await api(s.rt, 'GET', '/v1/me/preferences', { token: token(s) })).body,
    );
    expect(prefs.notify.defaultLeadDays).toEqual([7, 0]);
  });
});
