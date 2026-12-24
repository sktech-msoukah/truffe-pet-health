import { describe, expect, it } from 'vitest';
import {
  compareLocalDate,
  daysInMonth,
  isAfterToday,
  isLeapYear,
  isMonthAfterToday,
  isValidLocalDate,
  isValidYearMonth,
  todayInZone,
} from './dates.ts';

describe('[FR-048] [FR-059] [NFR-023] local date helpers', () => {
  it('[FR-048] leap years and month lengths', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2000)).toBe(true);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2023, 2)).toBe(28);
    expect(daysInMonth(2023, 4)).toBe(30);
    expect(daysInMonth(2023, 12)).toBe(31);
  });
  it('[FR-048] rejects impossible dates and months', () => {
    expect(isValidLocalDate('2024-02-29')).toBe(true);
    expect(isValidLocalDate('2023-02-29')).toBe(false);
    expect(isValidLocalDate('2023-13-01')).toBe(false);
    expect(isValidLocalDate('2023-1-01')).toBe(false);
    expect(isValidYearMonth('2023-12')).toBe(true);
    expect(isValidYearMonth('2023-00')).toBe(false);
  });
  it('[FR-059] today depends on the time zone', () => {
    const now = new Date('2026-12-23T23:30:00Z');
    expect(todayInZone('Europe/Paris', now)).toBe('2026-12-24');
    expect(todayInZone('America/New_York', now)).toBe('2026-12-23');
    expect(todayInZone('Pacific/Auckland', now)).toBe('2026-12-24');
  });
  it('[FR-059] comparisons', () => {
    expect(isAfterToday('2026-12-24', '2026-12-23')).toBe(true);
    expect(isAfterToday('2026-12-23', '2026-12-23')).toBe(false);
    expect(isMonthAfterToday('2027-01', '2026-12-23')).toBe(true);
    expect(isMonthAfterToday('2026-12', '2026-12-23')).toBe(false);
    expect(compareLocalDate('2020-01-01', '2020-01-02')).toBe(-1);
    expect(compareLocalDate('2020-01-02', '2020-01-02')).toBe(0);
    expect(compareLocalDate('2020-01-03', '2020-01-02')).toBe(1);
  });
});
