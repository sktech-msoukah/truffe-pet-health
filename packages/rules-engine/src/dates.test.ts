import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  ageInDays,
  elapsedHours,
  firstDayOfMonth,
  localDateOfInstant,
  maxDate,
  minDate,
  wholeWeeks,
} from './dates.ts';

describe('dates', () => {
  it('[NFR-023] adds calendar days across a leap day', () => {
    expect(addDays('2028-02-08', 21)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 21)).toBe('2027-01-21');
  });

  it('[NFR-023] counts 84 days from a 29 February birth', () => {
    expect(ageInDays('2028-02-29', '2028-05-23')).toBe(84);
  });

  it('[NFR-023] clamps months to the month end', () => {
    expect(addMonths('2026-08-31', 6)).toBe('2027-02-28');
    expect(addMonths('2027-04-15', -12)).toBe('2026-04-15');
  });

  it('rounds weeks down and never below 0', () => {
    expect(wholeWeeks(83)).toBe(11);
    expect(wholeWeeks(-4)).toBe(0);
  });

  it('[NFR-028] counts real elapsed hours across the Dublin DST change of 2027-03-28', () => {
    expect(elapsedHours('2027-03-27T23:30:00Z', '2027-03-28T10:30:00Z')).toBe(11);
    expect(elapsedHours('2027-03-28T10:00:00+01:00', '2027-03-28T10:00:00Z')).toBe(1);
  });

  it('converts an instant to a local date in a zone', () => {
    expect(localDateOfInstant('2026-12-31T23:30:00Z', 'Europe/Paris')).toBe('2027-01-01');
    expect(firstDayOfMonth('2026-02')).toBe('2026-02-01');
    expect(maxDate('2026-01-01', '2026-02-01')).toBe('2026-02-01');
    expect(minDate('2026-01-01', '2026-02-01')).toBe('2026-01-01');
  });
});
