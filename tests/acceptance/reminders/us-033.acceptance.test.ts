import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isAcceptanceEnabled } from '../../support/env.ts';
import {
  addDays,
  cleanupMain,
  createReminder,
  getCalendar,
  mustCreate,
  newPet,
  normIssues,
  remKey,
  resetNotify,
  seriesDates,
  setStatus,
  startMain,
  todayOf,
  api,
  token,
  type PetsSuite,
} from './helpers.ts';

/**
 * [US-033] [FR-090] [FR-091] [FR-054] [NFR-023] [NFR-034] Recurring reminders on dev (T036). Opt-in: RUN_ACCEPTANCE=1.
 * Creates: about 10 reminders, paced >= 3 s (about 40 s of pacing), 2 pets. Fixed dates sit inside the CL-02 window
 * (today - 5 years to today + 10 years).
 */
const enabled = isAcceptanceEnabled();
if (!enabled) console.warn('[T036] US-033 acceptance skipped: set RUN_ACCEPTANCE=1.');

describe.skipIf(!enabled)('US-033 acceptance (dev)', { timeout: 240_000 }, () => {
  let s: PetsSuite;
  let rexId = '';
  let minaId = '';

  beforeAll(async () => {
    s = await startMain('r33');
    await resetNotify(s);
    rexId = await newPet(s, 'Rex', 'dog');
    minaId = await newPet(s, 'Mina', 'cat');
  });
  afterAll(async () => cleanupMain(s));

  it('[FR-090] [FR-091] create recurring reminder: 2026-12-01, 2027-03-01, 2027-06-01 with lead times 7 and 1', async () => {
    const res = await createReminder(s, {
      petId: rexId,
      title: 'Vermifuge',
      category: 'antiparasitic',
      dueDate: '2026-12-01',
      recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
      leadDays: [1, 7],
    });
    expect(res.status).toBe(201);
    expect(res.body.series.leadDays).toEqual([7, 1]);
    expect(res.body.series.recurring).toBe(true);
    const id = res.body.series.seriesId;
    expect(await seriesDates(s, id, '2026-12-01', '2026-12-31')).toEqual(['2026-12-01']);
    expect(await seriesDates(s, id, '2027-03-01', '2027-03-31')).toEqual(['2027-03-01']);
    expect(await seriesDates(s, id, '2027-06-01', '2027-06-30')).toEqual(['2027-06-01']);
  });

  it('[FR-091] month-end rule: from 2027-01-31 the next ones are 02-28, 03-31, 04-30', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Monthly 31st',
      dueDate: '2027-01-31',
      recurrence: { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } },
      repeatFrom: 'due',
    });
    // The calendar window is capped at 92 days (CL-14): read the four months one by one.
    const dates: string[] = [];
    for (const [from, to] of [
      ['2027-01-01', '2027-01-31'],
      ['2027-02-01', '2027-02-28'],
      ['2027-03-01', '2027-03-31'],
      ['2027-04-01', '2027-04-30'],
    ] as const)
      dates.push(...(await seriesDates(s, created.series.seriesId, from, to)));
    expect(dates).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('[FR-091] ends after N: exactly 3 occurrences exist', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Three times',
      dueDate: '2027-01-04',
      recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'after', count: 3 } },
    });
    const dates = await seriesDates(s, created.series.seriesId, '2027-01-01', '2027-03-15');
    expect(dates).toHaveLength(3);
  });

  it('[FR-090] missing title: 400 VALIDATION_FAILED with issue required on title, nothing created', async () => {
    const res = await createReminder(s, { petId: rexId, title: undefined, dueDate: '2027-01-04' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(normIssues(res.body.details?.issues)).toContainEqual({
      path: 'title',
      code: 'required',
    });
  });

  it('[FR-091] [NFR-023] leap day yearly: 2028-02-29 then 2029-02-28, 2030-02-28, 2031-02-28, 2032-02-29', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Leap',
      dueDate: '2028-02-29',
      recurrence: { type: 'every', every: 1, unit: 'year', ends: { type: 'never' } },
      repeatFrom: 'due',
    });
    const id = created.series.seriesId;
    const expected: [string, string][] = [
      ['2028-02-01', '2028-02-29'],
      ['2029-02-01', '2029-02-28'],
      ['2030-02-01', '2030-02-28'],
      ['2031-02-01', '2031-02-28'],
      ['2032-02-01', '2032-02-29'],
    ];
    // Occurrences are projected within 24 months of today (OQ-12): only the years inside that horizon can be read
    // on dev. The later leap-day dates are asserted by the expandSeries unit tests (packages/shared recurrence).
    const horizon = addDays(todayOf(), 730);
    for (const [from, date] of expected.filter(([from]) => from < horizon)) {
      const to = `${from.slice(0, 4)}-03-05`;
      expect(await seriesDates(s, id, from, to)).toEqual([date]);
    }
  });

  it('[FR-091] ends on a date: weekly from 2027-01-04 until 2027-01-25 gives exactly 4', async () => {
    const created = await mustCreate(s, {
      petId: rexId,
      title: 'Until 25th',
      dueDate: '2027-01-04',
      recurrence: {
        type: 'every',
        every: 1,
        unit: 'week',
        ends: { type: 'on', date: '2027-01-25' },
      },
    });
    expect(await seriesDates(s, created.series.seriesId, '2027-01-01', '2027-03-15')).toEqual([
      '2027-01-04',
      '2027-01-11',
      '2027-01-18',
      '2027-01-25',
    ]);
  });

  it('[FR-090] lead time longer than the interval: weekly with 14 days is 400 lead_exceeds_interval', async () => {
    const res = await createReminder(s, {
      petId: rexId,
      title: 'Too long lead',
      dueDate: '2027-01-04',
      recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'never' } },
      leadDays: [14],
    });
    expect(res.status).toBe(400);
    expect(normIssues(res.body.details?.issues).map((i) => i.code)).toContain(
      'lead_exceeds_interval',
    );
  });

  it('[FR-090] [NFR-034] retried create does not duplicate: same Idempotency-Key gives 200 replay and one series', async () => {
    const key = remKey(s, 'idem');
    const input = { petId: minaId, title: 'Once only', dueDate: '2027-02-02' };
    const first = await createReminder(s, input, key);
    expect(first.status).toBe(201);
    const second = await createReminder(s, input, key);
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotent-replay')).toBe('true');
    expect(second.body.series.seriesId).toBe(first.body.series.seriesId);
    const list = await api<{ items: { title: string }[] }>(
      s.rt,
      'GET',
      `/v1/reminders?petId=${minaId}`,
      { token: token(s) },
    );
    expect(list.body.items.filter((i) => i.title === 'Once only')).toHaveLength(1);
    expect(todayOf()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('[FR-090] [FR-054] archived pet: creating a reminder for a deceased pet is 409 RESOURCE_READ_ONLY', async () => {
    expect((await setStatus(s, minaId, 'deceased')).status).toBe(200);
    const res = await createReminder(s, { petId: minaId, title: 'Late', dueDate: '2027-02-02' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RESOURCE_READ_ONLY');
    expect(res.body.details).toMatchObject({ reason: 'pet_not_active' });
    expect(
      (await getCalendar(s, '2027-02-01', '2027-02-28')).body.items.some((i) => i.title === 'Late'),
    ).toBe(false);
  });
});
