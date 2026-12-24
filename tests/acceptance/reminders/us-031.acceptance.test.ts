import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  LATENCY_BUDGET_MS,
  api,
  cleanupMain,
  getCalendar,
  mustCreate,
  newPet,
  plus,
  resetNotify,
  setStatus,
  startMain,
  todayOf,
  token,
  type CalendarBody,
  type ErrBody,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-031] [FR-083] [FR-084] [FR-085] [FR-089] [FR-054] [NFR-002] Calendar acceptance on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * Views, drag and drop and the 320 px layout are browser behaviour (T035, Playwright); this file checks what the API
 * gives them. Creates: 4 reminders (paced >= 3 s), 2 pets.
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-031 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-031 acceptance (dev)', { timeout: 180_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  let minaId = '';
  let vermifugeSeries = '';
  const today = todayOf();

  beforeAll(async () => {
    s = await startMain('r31');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
    minaId = await newPet(s, 'Mina', 'cat');
    vermifugeSeries = (
      await mustCreate(s, {
        petId: rexId,
        title: 'Vermifuge',
        category: 'antiparasitic',
        dueDate: '2026-12-01',
        recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
        leadDays: [7, 1],
      })
    ).series.seriesId;
    await mustCreate(s, {
      petId: minaId,
      title: 'Medication Mina',
      category: 'medication',
      dueDate: plus(today, 20),
    });
    await mustCreate(s, {
      petId: minaId,
      title: 'Groomer Mina',
      category: 'appointment',
      dueDate: plus(today, 21),
      dueTime: '14:00',
    });
  });
  afterAll(async () => cleanupMain(s));

  it('[FR-083] views: a month range answers items ordered by date, with the owner zone and today', async () => {
    const res = await getCalendar(s, plus(today, 0), plus(today, 40));
    expect(res.status).toBe(200);
    expect(res.body.timeZone).toBe('Europe/Paris');
    expect(res.body.today).toBe(today);
    const dates = res.body.items.map((i) => i.dueDate);
    expect([...dates].sort()).toEqual(dates);
    expect(res.body.truncated).toBe(false);
  });

  it('[FR-084] items distinguishable: pet colour, category and a text title on every item', async () => {
    const res = await getCalendar(s, plus(today, 0), plus(today, 40));
    const mina = res.body.items.filter((i) => i.petId === minaId);
    expect(mina.length).toBeGreaterThanOrEqual(2);
    for (const item of mina) {
      expect(item.petColour).toBeGreaterThanOrEqual(0);
      expect(item.petColour).toBeLessThanOrEqual(7);
      expect(item.petName).toBe('Mina');
      expect(item.category.length).toBeGreaterThan(0);
      expect(item.title.length).toBeGreaterThan(0);
    }
    expect(res.body.pets.find((p) => p.petId === minaId)?.name).toBe('Mina');
  });

  it('[FR-085] filter persists: PUT then GET returns it, and the query filter narrows the items', async () => {
    const put = await api(s.rt, 'PUT', '/v1/calendar/filter', {
      token: token(s),
      body: { petIds: [minaId], categories: ['medication'] },
    });
    expect(put.status).toBe(200);
    const got = await api<{ petIds: string[]; categories: string[] }>(
      s.rt,
      'GET',
      '/v1/calendar/filter',
      { token: token(s) },
    );
    expect(got.body.petIds).toEqual([minaId]);
    expect(got.body.categories).toEqual(['medication']);
    const res = await getCalendar(s, plus(today, 0), plus(today, 40), {
      petIds: [minaId],
      categories: ['medication'],
    });
    expect(res.body.items.length).toBeGreaterThanOrEqual(1);
    expect(res.body.items.every((i) => i.petId === minaId && i.category === 'medication')).toBe(
      true,
    );
  });

  it('[FR-089] navigation: any 92-day window works, a longer or inverted one is 400', async () => {
    expect((await getCalendar(s, '2027-03-01', '2027-03-31')).status).toBe(200);
    const tooLarge = await getCalendar(s, '2027-01-01', '2027-06-30');
    expect(tooLarge.status).toBe(400);
    expect((tooLarge.body as ErrBody).details?.issues?.[0]?.code).toBe('range_too_large');
    const inverted = await getCalendar(s, '2027-03-31', '2027-03-01');
    expect(inverted.status).toBe(400);
    expect((inverted.body as ErrBody).details?.issues?.[0]?.code).toBe('range_inverted');
  });

  it('[FR-083] empty period: a window without items answers an empty list', async () => {
    const res = await getCalendar(s, '2031-01-01', '2031-01-31');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  it('[FR-083] [FR-091] projected occurrences of a recurring reminder: 2027-03-01 is shown although not stored', async () => {
    const res = await getCalendar(s, '2027-03-01', '2027-03-31');
    const item = res.body.items.find((i) => i.seriesId === vermifugeSeries);
    expect(item?.dueDate).toBe('2027-03-01');
    expect(item?.projected).toBe(true);
    expect(item?.recurring).toBe(true);
  });

  it('[NFR-002] a 92-day window of a daily reminder stays within the latency budget and the item cap', async () => {
    await mustCreate(s, {
      petId: rexId,
      title: 'Daily',
      category: 'other',
      dueDate: today,
      recurrence: { type: 'every', every: 1, unit: 'day', ends: { type: 'never' } },
      leadDays: [],
    });
    const res = await getCalendar(s, today, plus(today, 91));
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeLessThanOrEqual(500);
    expect(res.ms).toBeLessThanOrEqual(LATENCY_BUDGET_MS * 2);
  });

  it('[FR-054] [FR-084] archived pets are hidden: no Mina item, Mina not offered in the pet list', async () => {
    const dec = await setStatus(s, minaId, 'deceased');
    expect(dec.status).toBe(200);
    const res = await getCalendar(s, plus(today, 0), plus(today, 40));
    const body: CalendarBody = res.body;
    expect(body.items.some((i) => i.petId === minaId)).toBe(false);
    expect(body.pets.some((p) => p.petId === minaId)).toBe(false);
  });
});
