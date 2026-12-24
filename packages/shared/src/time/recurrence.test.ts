import { describe, expect, it } from 'vitest';
import {
  HORIZON_MONTHS,
  expandSeries,
  intervalDays,
  leadsFitInterval,
  nextAfter,
  occurrenceDate,
  type Recurrence,
  type RecurrenceEnd,
  type SeriesSchedule,
} from './recurrence.ts';

const never: RecurrenceEnd = { type: 'never' };
const every = (
  n: number,
  unit: 'days' | 'weeks' | 'months' | 'years',
  ends: RecurrenceEnd = never,
): Recurrence => ({
  type: 'every',
  every: n,
  unit,
  ends,
});
const sched = (
  anchorDate: string,
  recurrence: Recurrence,
  extra: Partial<SeriesSchedule> = {},
): SeriesSchedule => ({
  anchorDate,
  anchorSeq: 1,
  recurrence,
  ...extra,
});

describe('occurrenceDate', () => {
  it('[FR-091] none: only the anchor', () => {
    const s = sched('2026-12-01', { type: 'none' });
    expect(occurrenceDate(s, 1)).toBe('2026-12-01');
    expect(occurrenceDate(s, 2)).toBeNull();
    expect(occurrenceDate(s, 0)).toBeNull();
  });

  it('[FR-091] days, weeks, months, years from the anchor', () => {
    expect(occurrenceDate(sched('2026-12-01', every(10, 'days')), 3)).toBe('2026-12-21');
    expect(occurrenceDate(sched('2026-12-01', every(2, 'weeks')), 3)).toBe('2026-12-29');
    expect(occurrenceDate(sched('2026-12-01', every(3, 'months')), 2)).toBe('2027-03-01');
    expect(occurrenceDate(sched('2026-12-01', every(2, 'years')), 3)).toBe('2030-12-01');
  });

  it('[FR-091] month-end: 2027-01-31 monthly gives 02-28, 03-31, 04-30 (never chained)', () => {
    const s = sched('2027-01-31', every(1, 'months'));
    expect([1, 2, 3, 4, 5].map((q) => occurrenceDate(s, q))).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
  });

  for (const day of [29, 30, 31]) {
    it(`[FR-091] month-end: every ${day}th over 24 months is clamped to the last day`, () => {
      // Anchor in a month that has the day: 2027-01 (31 days).
      const anchor = `2027-01-${day}`;
      const s = sched(anchor, every(1, 'months'));
      for (let k = 0; k < 24; k += 1) {
        const month = new Date(Date.UTC(2027, k, 1));
        const y = month.getUTCFullYear();
        const m = month.getUTCMonth() + 1;
        const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const expected = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
        expect(occurrenceDate(s, k + 1)).toBe(expected);
      }
    });
  }

  it('[FR-091] leap day: 2028-02-29 yearly gives 2029-02-28 ... 2032-02-29', () => {
    const s = sched('2028-02-29', every(1, 'years'));
    expect([1, 2, 3, 4, 5].map((q) => occurrenceDate(s, q))).toEqual([
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
      '2031-02-28',
      '2032-02-29',
    ]);
  });

  it('[FR-091] leap day: every 12 months and the 2027-02-28 -> 2028 monthly path', () => {
    expect(occurrenceDate(sched('2028-02-29', every(12, 'months')), 2)).toBe('2029-02-28');
    expect(occurrenceDate(sched('2027-12-31', every(2, 'months')), 2)).toBe('2028-02-29');
  });

  it('[FR-091] ends after N counts every seq; ends on keeps dates <= the date', () => {
    const after = sched('2026-12-01', every(1, 'weeks', { type: 'after', count: 3 }));
    expect(occurrenceDate(after, 3)).toBe('2026-12-15');
    expect(occurrenceDate(after, 4)).toBeNull();
    const on = sched('2026-12-01', every(1, 'weeks', { type: 'on', date: '2026-12-15' }));
    expect(occurrenceDate(on, 3)).toBe('2026-12-15');
    expect(occurrenceDate(on, 4)).toBeNull();
  });

  it('[FR-096] endsBeforeSeq cuts the series (split)', () => {
    const s = sched('2026-12-01', every(1, 'days'), { endsBeforeSeq: 4 });
    expect(occurrenceDate(s, 3)).toBe('2026-12-03');
    expect(occurrenceDate(s, 4)).toBeNull();
  });

  it('[FR-091] a later anchorSeq counts from the anchor', () => {
    const s = sched('2027-03-01', every(1, 'months'), { anchorSeq: 5 });
    expect(occurrenceDate(s, 4)).toBeNull();
    expect(occurrenceDate(s, 5)).toBe('2027-03-01');
    expect(occurrenceDate(s, 6)).toBe('2027-04-01');
  });
});

describe('expandSeries', () => {
  const today = '2026-12-01';

  it('[FR-091] projects a window, inclusive bounds', () => {
    const s = sched('2026-12-01', every(1, 'weeks'));
    const r = expandSeries(s, '2026-12-08', '2026-12-22', { today });
    expect(r).toEqual([
      { seq: 2, dueDate: '2026-12-08' },
      { seq: 3, dueDate: '2026-12-15' },
      { seq: 4, dueDate: '2026-12-22' },
    ]);
  });

  it('[FR-091] "ends after 3" shows exactly 3 items', () => {
    const s = sched('2026-12-01', every(1, 'days', { type: 'after', count: 3 }));
    expect(expandSeries(s, '2026-01-01', '2030-01-01', { today })).toHaveLength(3);
  });

  it('[FR-091] skips materialised seqs and honours startSeq', () => {
    const s = sched('2026-12-01', every(1, 'days'));
    const r = expandSeries(s, '2026-12-01', '2026-12-06', {
      today,
      startSeq: 2,
      materialisedSeqs: new Set([3]),
    });
    expect(r.map((o) => o.seq)).toEqual([2, 4, 5, 6]);
  });

  it('[FR-091] stops at the 24-month horizon', () => {
    const s = sched('2026-12-01', every(1, 'months'));
    const r = expandSeries(s, '2026-12-01', '2040-01-01', { today });
    expect(HORIZON_MONTHS).toBe(24);
    expect(r.at(-1)?.dueDate).toBe('2028-12-01');
    expect(r).toHaveLength(25);
  });

  it('[FR-091] caps at 500 items (and at a smaller limit)', () => {
    const s = sched('2026-12-01', every(1, 'days'));
    expect(expandSeries(s, '2026-12-01', '2028-12-01', { today })).toHaveLength(500);
    expect(expandSeries(s, '2026-12-01', '2028-12-01', { today, limit: 3 })).toHaveLength(3);
    expect(expandSeries(s, '2026-12-01', '2028-12-01', { today, limit: 9999 })).toHaveLength(500);
  });

  it('[FR-091] none projects only the anchor; empty window gives []', () => {
    const s = sched('2026-12-10', { type: 'none' });
    expect(expandSeries(s, '2026-12-01', '2026-12-31', { today })).toEqual([
      { seq: 1, dueDate: '2026-12-10' },
    ]);
    expect(expandSeries(s, '2027-01-01', '2027-01-31', { today })).toEqual([]);
  });
});

describe('nextAfter', () => {
  it('[FR-093] repeat from due date uses the anchor schedule', () => {
    const s = sched('2027-01-31', every(1, 'months'));
    expect(nextAfter(s, 1)).toEqual({ seq: 2, dueDate: '2027-02-28', reanchored: false });
    expect(nextAfter(s, 2)).toEqual({ seq: 3, dueDate: '2027-03-31', reanchored: false });
  });

  it('[FR-093] repeat from completion date re-anchors on completedOn + interval', () => {
    const s = sched('2026-12-01', every(3, 'months'));
    expect(nextAfter(s, 1, '2026-12-10')).toEqual({
      seq: 2,
      dueDate: '2027-03-10',
      reanchored: true,
    });
    expect(nextAfter(sched('2026-12-01', every(1, 'months')), 1, '2027-01-31')).toEqual({
      seq: 2,
      dueDate: '2027-02-28',
      reanchored: true,
    });
  });

  it('[FR-095] ends: none, after N, on date, endsBeforeSeq', () => {
    expect(nextAfter(sched('2026-12-01', { type: 'none' }), 1)).toBeNull();
    const after = sched('2026-12-01', every(1, 'days', { type: 'after', count: 2 }));
    expect(nextAfter(after, 1)?.seq).toBe(2);
    expect(nextAfter(after, 2)).toBeNull();
    expect(nextAfter(after, 2, '2026-12-02')).toBeNull();
    const on = sched('2026-12-01', every(1, 'days', { type: 'on', date: '2026-12-05' }));
    expect(nextAfter(on, 4)?.dueDate).toBe('2026-12-05');
    expect(nextAfter(on, 5)).toBeNull();
    expect(nextAfter(on, 4, '2026-12-05')).toBeNull(); // completion + 1 day = 12-06 > end
    expect(nextAfter(sched('2026-12-01', every(1, 'days'), { endsBeforeSeq: 3 }), 2)).toBeNull();
  });
});

describe('lead vs interval', () => {
  it('[FR-090] interval length in days (CL-03, OQ-2)', () => {
    expect(intervalDays({ type: 'none' })).toBeNull();
    expect(intervalDays(every(2, 'weeks'))).toBe(14);
    expect(intervalDays(every(1, 'months'))).toBe(28);
    expect(intervalDays(every(1, 'years'))).toBe(365);
    expect(intervalDays(every(5, 'days'))).toBe(5);
  });

  it('[FR-090] a 14-day lead on a weekly series is refused; strictly shorter passes', () => {
    expect(leadsFitInterval([14], every(1, 'weeks'))).toBe(false);
    expect(leadsFitInterval([7], every(1, 'weeks'))).toBe(false);
    expect(leadsFitInterval([3, 1, 0], every(1, 'weeks'))).toBe(true);
    expect(leadsFitInterval([60], { type: 'none' })).toBe(true);
  });
});
