import { describe, expect, it } from 'vitest';
import {
  courseLastDay,
  doseSendSlot,
  doseSlot,
  expandDoses,
  firstSeqAfter,
  firstSeqOnOrAfter,
  slotsPerDay,
  type DoseSchedule,
} from './doses.ts';
import { computeSend } from './planning.ts';

const fmt = (r: { dueDate: string; dueTime: string }[]) =>
  r.map((x) => `${x.dueDate} ${x.dueTime}`);

describe('doses', () => {
  it('[FR-070] times: two doses a day', () => {
    const s: DoseSchedule = { kind: 'times', times: ['20:00', '08:00'] };
    expect(doseSlot(s, '2026-11-28', 1)).toEqual({ dueDate: '2026-11-28', dueTime: '08:00' });
    expect(doseSlot(s, '2026-11-28', 4)).toEqual({ dueDate: '2026-11-29', dueTime: '20:00' });
    expect(doseSlot(s, '2026-11-28', 0)).toBeNull();
    expect(doseSlot(s, '2026-11-28', 1.5)).toBeNull();
    expect(doseSlot(s, '2026-11-28', 5, '2026-11-29')).toBeNull();
    expect(slotsPerDay(s, 3)).toBe(2);
  });

  it('[FR-070] [NFR-023] every 8 h across midnight, 2 days', () => {
    const s: DoseSchedule = { kind: 'every_hours', every: 8, firstTime: '22:00' };
    const last = courseLastDay('2026-11-28', { type: 'days', count: 2 });
    expect(last).toBe('2026-11-29');
    expect(fmt(expandDoses(s, '2026-11-28', last, '2026-11-28', '2026-12-31'))).toEqual([
      '2026-11-28 22:00',
      '2026-11-29 06:00',
      '2026-11-29 14:00',
      '2026-11-29 22:00',
    ]);
    expect(slotsPerDay(s, 1)).toBe(3);
  });

  it('[FR-070] weekdays starting mid-week (Monday and Thursday from a Wednesday)', () => {
    const s: DoseSchedule = { kind: 'weekdays', days: [4, 1], times: ['09:00', '21:00'] };
    // 2026-12-02 is a Wednesday
    const r = expandDoses(s, '2026-12-02', null, '2026-12-02', '2026-12-14');
    expect(fmt(r)).toEqual([
      '2026-12-03 09:00',
      '2026-12-03 21:00',
      '2026-12-07 09:00',
      '2026-12-07 21:00',
      '2026-12-10 09:00',
      '2026-12-10 21:00',
      '2026-12-14 09:00',
      '2026-12-14 21:00',
    ]);
    expect(r.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(slotsPerDay(s, 1)).toBe(2);
    expect(slotsPerDay(s, 2)).toBe(0);
  });

  it('[FR-070] weekdays starting after the last listed day of the week', () => {
    const s: DoseSchedule = { kind: 'weekdays', days: [1], times: ['09:00'] };
    // Friday 2026-12-04
    expect(doseSlot(s, '2026-12-04', 1)).toEqual({ dueDate: '2026-12-07', dueTime: '09:00' });
    expect(doseSlot(s, '2026-12-04', 3)).toEqual({ dueDate: '2026-12-21', dueTime: '09:00' });
  });

  it('firstSeqOnOrAfter agrees with brute force for every kind', () => {
    const schedules: DoseSchedule[] = [
      { kind: 'times', times: ['08:00', '12:00', '20:00'] },
      { kind: 'every_hours', every: 5, firstTime: '07:30' },
      { kind: 'every_hours', every: 36, firstTime: '10:00' },
      { kind: 'weekdays', days: [2, 5, 7], times: ['08:00', '20:00'] },
    ];
    for (const s of schedules) {
      for (const start of ['2026-12-02', '2026-12-06', '2026-12-07']) {
        for (let o = -1; o < 40; o += 1) {
          const date = new Date(Date.UTC(2026, 11, 2 + o)).toISOString().slice(0, 10);
          const got = firstSeqOnOrAfter(s, start, date);
          const d = doseSlot(s, start, got)?.dueDate ?? '';
          expect(d >= date).toBe(true);
          if (got > 1) expect((doseSlot(s, start, got - 1)?.dueDate ?? '') < date).toBe(true);
        }
      }
    }
  });

  it('[FR-070] leap day and days 1 and 365', () => {
    const s: DoseSchedule = { kind: 'times', times: ['08:00'] };
    expect(courseLastDay('2028-02-28', { type: 'days', count: 3 })).toBe('2028-03-01');
    expect(fmt(expandDoses(s, '2028-02-28', '2028-03-01', '2028-02-01', '2028-03-31'))).toEqual([
      '2028-02-28 08:00',
      '2028-02-29 08:00',
      '2028-03-01 08:00',
    ]);
    expect(courseLastDay('2026-12-01', { type: 'days', count: 1 })).toBe('2026-12-01');
    expect(courseLastDay('2026-12-01', { type: 'until', date: '2026-12-09' })).toBe('2026-12-09');
    const last = courseLastDay('2026-01-01', { type: 'days', count: 365 });
    expect(last).toBe('2026-12-31');
    expect(expandDoses(s, '2026-01-01', last, '2026-01-01', '2030-01-01', 1000)).toHaveLength(365);
    expect(doseSlot(s, '2026-01-01', 366, last)).toBeNull();
  });

  it('[FR-070] ongoing is bounded by the 24-month horizon and the cap', () => {
    const s: DoseSchedule = { kind: 'times', times: ['08:00'] };
    expect(courseLastDay('2026-12-01', { type: 'ongoing' })).toBeNull();
    const r = expandDoses(s, '2026-12-01', null, '2026-12-01', '2040-01-01', 5000);
    expect(r.at(-1)?.dueDate).toBe('2028-12-01');
    expect(r).toHaveLength(732);
    expect(expandDoses(s, '2026-12-01', null, '2026-12-01', '2040-01-01')).toHaveLength(500);
    expect(expandDoses(s, '2026-12-10', null, '2026-12-01', '2026-12-03')).toEqual([]);
  });

  it('[NFR-023] [FR-072] firstSeqAfter on DST days (Paris 2027-03-28 gap)', () => {
    const s: DoseSchedule = { kind: 'times', times: ['02:00', '02:30', '03:00'] };
    const zone = 'Europe/Paris';
    // 02:30 local does not exist: sent at 03:30 CEST = 01:30Z; 02:00 -> 03:00 CEST = 01:00Z; 03:00 -> 01:00Z
    expect(computeSend('2027-03-28', '02:30', zone).sendAtUtc).toBe('2027-03-28T01:30:00.000Z');
    const at = new Date('2027-03-28T00:30:00Z');
    expect(firstSeqAfter(s, '2027-03-28', '2027-03-28', at, zone)).toBe(1);
    expect(
      firstSeqAfter(s, '2027-03-28', '2027-03-28', new Date('2027-03-28T01:00:00Z'), zone),
    ).toBe(2);
    expect(
      firstSeqAfter(s, '2027-03-28', '2027-03-28', new Date('2027-03-28T01:30:00Z'), zone),
    ).toBe(3); // A3: the 03:00 dose is sent at 01:35Z, after the 02:30 dose (no inversion, none skipped)
  });

  it('[NFR-023] firstSeqAfter on fall back, New York and Auckland', () => {
    const s: DoseSchedule = { kind: 'times', times: ['02:00', '02:30', '03:00'] };
    // Paris 2027-10-31: 02:00 and 02:30 take the earlier offset (CEST, 00:00Z and 00:30Z); 03:00 CET = 02:00Z
    expect(
      firstSeqAfter(s, '2027-10-31', null, new Date('2027-10-31T00:00:00Z'), 'Europe/Paris'),
    ).toBe(2);
    expect(
      firstSeqAfter(s, '2027-10-31', null, new Date('2027-10-31T00:30:00Z'), 'Europe/Paris'),
    ).toBe(3);
    expect(
      firstSeqAfter(s, '2027-10-31', null, new Date('2027-10-31T02:00:00Z'), 'Europe/Paris'),
    ).toBe(4);
    // New York 2027-03-14: 02:30 -> 03:30 EDT = 07:30Z
    expect(
      firstSeqAfter(
        s,
        '2027-03-14',
        '2027-03-14',
        new Date('2027-03-14T07:00:00Z'),
        'America/New_York',
      ),
    ).toBe(2);
    // Auckland 2027-04-04 fall back; seq after the last dose of a one-day course is null
    expect(
      firstSeqAfter(
        s,
        '2027-04-04',
        '2027-04-04',
        new Date('2027-04-04T23:00:00Z'),
        'Pacific/Auckland',
      ),
    ).toBeNull();
  });

  it('[NFR-023] [FR-072] doseSendSlot is strictly increasing on the Paris spring-forward night (02:00, 02:30, 03:00)', () => {
    const s: DoseSchedule = { kind: 'times', times: ['02:00', '02:30', '03:00'] };
    const zone = 'Europe/Paris';
    const slots = [1, 2, 3].map((seq) => doseSendSlot(s, '2027-03-28', seq, zone));
    // raw: 02:00 -> 01:00Z, 02:30 -> 01:30Z, 03:00 -> 01:00Z (inverted); the 03:00 dose is pushed to 01:35Z
    expect(slots).toEqual(['2027-03-28T01:00', '2027-03-28T01:30', '2027-03-28T01:35']);
    // no dose skipped: each instant lands on exactly the next seq
    expect(
      firstSeqAfter(s, '2027-03-28', '2027-03-28', new Date('2027-03-28T00:30:00Z'), zone),
    ).toBe(1);
    expect(
      firstSeqAfter(s, '2027-03-28', '2027-03-28', new Date('2027-03-28T01:00:00Z'), zone),
    ).toBe(2);
    expect(
      firstSeqAfter(s, '2027-03-28', '2027-03-28', new Date('2027-03-28T01:30:00Z'), zone),
    ).toBe(3);
    expect(
      firstSeqAfter(s, '2027-03-28', '2027-03-28', new Date('2027-03-28T01:35:00Z'), zone),
    ).toBeNull();
  });

  it('[NFR-023] doseSendSlot equals the plain slot outside gap nights and is increasing over a week', () => {
    const s: DoseSchedule = { kind: 'every_hours', every: 8, firstTime: '22:00' };
    const zone = 'Europe/Paris';
    let prev = '';
    for (let seq = 1; seq <= 60; seq += 1) {
      const slot = doseSendSlot(s, '2027-03-24', seq, zone);
      expect(slot > prev).toBe(true);
      prev = slot;
    }
    expect(doseSendSlot(s, '2026-12-01', 1, zone)).toBe('2026-12-01T21:00');
    expect(() => doseSendSlot(s, '2026-12-01', 0, zone)).toThrow(RangeError);
  });
});
