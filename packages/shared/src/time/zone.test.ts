import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysBetween,
  isValidLocalTime,
  isValidZone,
  localToUtc,
  shiftDate,
  todayInZone,
} from './zone.ts';

const iso = (d: Date) => d.toISOString();

describe('zone helpers', () => {
  it('[FR-092] isValidZone accepts IANA names only', () => {
    expect(isValidZone('Europe/Paris')).toBe(true);
    expect(isValidZone('Pacific/Auckland')).toBe(true);
    for (const bad of ['', 'local', 'UTC+2', 'Mars/Base', 'Europe/Pariss'])
      expect(isValidZone(bad)).toBe(false);
  });

  it('[FR-092] todayInZone follows the zone, not UTC', () => {
    const now = new Date('2026-11-27T23:30:00Z');
    expect(todayInZone('Europe/Paris', now)).toBe('2026-11-28');
    expect(todayInZone('America/New_York', now)).toBe('2026-11-27');
    expect(todayInZone('Pacific/Auckland', now)).toBe('2026-11-28');
    expect(() => todayInZone('nope', now)).toThrow(RangeError);
  });

  it('[FR-091] date arithmetic helpers', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(shiftDate('2027-01-31', { months: 1 })).toBe('2027-02-28');
    expect(daysBetween('2026-11-28', '2026-12-03')).toBe(5);
    expect(daysBetween('2026-11-28', '2026-11-25')).toBe(-3);
    expect(() => addDays('2027-02-30', 1)).toThrow(RangeError);
    expect(isValidLocalTime('23:59')).toBe(true);
    expect(isValidLocalTime('24:00')).toBe(false);
  });

  it('[NFR-023] localToUtc rejects bad input', () => {
    expect(() => localToUtc('2027-02-30', '09:00', 'Europe/Paris')).toThrow(RangeError);
    expect(() => localToUtc('2027-02-20', '9:00', 'Europe/Paris')).toThrow(RangeError);
    expect(() => localToUtc('2027-02-20', '09:00', 'bad')).toThrow(RangeError);
  });

  describe('[NFR-023] DST matrix', () => {
    // [zone, date, time, expected UTC]
    const cases: [string, string, string, string][] = [
      // Europe/Paris spring forward 2027-03-28 (02:00 -> 03:00), CET +1 / CEST +2
      ['Europe/Paris', '2027-03-28', '00:00', '2027-03-27T23:00:00.000Z'],
      ['Europe/Paris', '2027-03-28', '02:30', '2027-03-28T01:30:00.000Z'], // gap: 03:30 CEST
      ['Europe/Paris', '2027-03-28', '09:00', '2027-03-28T07:00:00.000Z'],
      ['Europe/Paris', '2027-03-28', '23:55', '2027-03-28T21:55:00.000Z'],
      // Europe/Paris fall back 2027-10-31 (03:00 -> 02:00)
      ['Europe/Paris', '2027-10-31', '00:00', '2027-10-30T22:00:00.000Z'],
      ['Europe/Paris', '2027-10-31', '02:30', '2027-10-31T00:30:00.000Z'], // ambiguous: earlier (CEST)
      ['Europe/Paris', '2027-10-31', '09:00', '2027-10-31T08:00:00.000Z'],
      ['Europe/Paris', '2027-10-31', '23:55', '2027-10-31T22:55:00.000Z'],
      // America/New_York spring forward 2027-03-14 (02:00 -> 03:00), EST -5 / EDT -4
      ['America/New_York', '2027-03-14', '00:00', '2027-03-14T05:00:00.000Z'],
      ['America/New_York', '2027-03-14', '02:30', '2027-03-14T07:30:00.000Z'], // gap: 03:30 EDT
      ['America/New_York', '2027-03-14', '09:00', '2027-03-14T13:00:00.000Z'],
      ['America/New_York', '2027-03-14', '23:55', '2027-03-15T03:55:00.000Z'],
      // Pacific/Auckland fall back 2027-04-04 (03:00 NZDT -> 02:00 NZST), +13 / +12
      ['Pacific/Auckland', '2027-04-04', '00:00', '2027-04-03T11:00:00.000Z'],
      ['Pacific/Auckland', '2027-04-04', '02:30', '2027-04-03T13:30:00.000Z'], // ambiguous: earlier (NZDT)
      ['Pacific/Auckland', '2027-04-04', '09:00', '2027-04-03T21:00:00.000Z'],
      ['Pacific/Auckland', '2027-04-04', '23:55', '2027-04-04T11:55:00.000Z'],
    ];
    for (const [zone, date, time, utc] of cases) {
      it(`${zone} ${date} ${time} -> ${utc}`, () => {
        expect(iso(localToUtc(date, time, zone))).toBe(utc);
      });
    }

    it('also handles the other two directions (NY fall back, Auckland spring forward)', () => {
      expect(iso(localToUtc('2027-11-07', '01:30', 'America/New_York'))).toBe(
        '2027-11-07T05:30:00.000Z',
      );
      expect(iso(localToUtc('2027-09-26', '02:30', 'Pacific/Auckland'))).toBe(
        '2027-09-25T14:30:00.000Z',
      );
    });

    it('a time exactly at the gap start moves to the end of the gap', () => {
      expect(iso(localToUtc('2027-03-28', '02:00', 'Europe/Paris'))).toBe(
        '2027-03-28T01:00:00.000Z',
      );
    });
  });
});
