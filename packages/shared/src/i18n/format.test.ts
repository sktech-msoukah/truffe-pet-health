import { describe, expect, it } from 'vitest';
import { formatDate, formatDateTime, formatNumber, formatTime, formatWeightKg } from './format';

const PARIS = { timeZone: 'Europe/Paris' };
const DUBLIN = { timeZone: 'Europe/Dublin' };

describe('[FR-035] [US-015] dates', () => {
  it('[US-015] formats fr as dd/MM/yyyy', () => {
    expect(formatDate('2026-03-01', 'fr', PARIS)).toBe('01/03/2026');
  });
  it('[US-015] formats en as dd MMM yyyy', () => {
    expect(formatDate('2026-03-01', 'en', PARIS)).toBe('01 Mar 2026');
    expect(formatDate('2026-09-05', 'en', PARIS)).toBe('05 Sep 2026');
  });
  it('[FR-035] handles 29 Feb 2028', () => {
    expect(formatDate('2028-02-29', 'fr', PARIS)).toBe('29/02/2028');
    expect(formatDate('2028-02-29', 'en', PARIS)).toBe('29 Feb 2028');
  });
  it('[FR-035] date-only strings are calendar dates, whatever the zone', () => {
    expect(formatDate('2026-03-01', 'fr', { timeZone: 'Pacific/Auckland' })).toBe('01/03/2026');
    expect(formatDate('2026-03-01', 'fr', { timeZone: 'America/Los_Angeles' })).toBe('01/03/2026');
  });
  it('[FR-035] midnight UTC differs per explicit zone', () => {
    const d = new Date('2026-03-01T00:00:00Z');
    expect(formatDate(d, 'fr', { timeZone: 'UTC' })).toBe('01/03/2026');
    expect(formatDate(d, 'fr', { timeZone: 'America/New_York' })).toBe('28/02/2026');
    expect(formatDate(d, 'fr', { timeZone: 'Asia/Tokyo' })).toBe('01/03/2026');
    expect(formatTime(d, 'fr', { timeZone: 'UTC' })).toBe('00:00');
  });
  it('[FR-035] rejects invalid dates', () => {
    expect(() => formatDate('nope', 'fr', PARIS)).toThrow(RangeError);
  });
  it('[NFR-023] unknown language falls back to the default format', () => {
    expect(formatDate('2026-03-01', 'de', PARIS)).toBe('01/03/2026');
  });
});

describe('[FR-035] times and DST', () => {
  it('[FR-035] 24 h in both languages', () => {
    const d = new Date('2026-07-01T13:05:00Z');
    expect(formatTime(d, 'fr', PARIS)).toBe('15:05');
    expect(formatTime(d, 'en', PARIS)).toBe('15:05');
  });
  it('[FR-035] Paris spring-forward day (2026-03-29)', () => {
    expect(formatTime(new Date('2026-03-29T00:59:00Z'), 'fr', PARIS)).toBe('01:59');
    expect(formatTime(new Date('2026-03-29T01:00:00Z'), 'fr', PARIS)).toBe('03:00');
  });
  it('[FR-035] Paris fall-back day (2026-10-25)', () => {
    expect(formatTime(new Date('2026-10-25T00:30:00Z'), 'fr', PARIS)).toBe('02:30');
    expect(formatTime(new Date('2026-10-25T01:30:00Z'), 'fr', PARIS)).toBe('02:30');
    expect(formatTime(new Date('2026-10-25T02:00:00Z'), 'fr', PARIS)).toBe('03:00');
  });
  it('[FR-035] Dublin DST days (UTC+0 winter, UTC+1 summer)', () => {
    expect(formatTime(new Date('2026-03-29T00:59:00Z'), 'en', DUBLIN)).toBe('00:59');
    expect(formatTime(new Date('2026-03-29T01:00:00Z'), 'en', DUBLIN)).toBe('02:00');
    expect(formatTime(new Date('2026-10-25T00:30:00Z'), 'en', DUBLIN)).toBe('01:30');
    expect(formatTime(new Date('2026-10-25T01:30:00Z'), 'en', DUBLIN)).toBe('01:30');
  });
  it('[FR-035] midnight renders 00:00, never 24:00', () => {
    expect(formatTime(new Date('2026-01-01T23:00:00Z'), 'fr', PARIS)).toBe('00:00');
  });
  it('[FR-035] date and time share the zone', () => {
    expect(formatDateTime('2026-03-01T23:30:00Z', 'fr', PARIS)).toBe('02/03/2026 00:30');
    expect(formatDateTime('2026-03-01T23:30:00Z', 'en', PARIS)).toBe('02 Mar 2026 00:30');
  });
});

describe('[FR-035] numbers and weights', () => {
  it('[US-015] weights use the locale separator and a non-breaking space', () => {
    expect(formatWeightKg(23.4, 'fr')).toBe('23,4 kg');
    expect(formatWeightKg(23.4, 'en')).toBe('23.4 kg');
    expect(formatWeightKg(4, 'en')).toBe('4 kg');
  });
  it('[FR-035] numbers use the locale decimal separator', () => {
    expect(formatNumber(1.5, 'fr')).toBe('1,5');
    expect(formatNumber(1.5, 'en')).toBe('1.5');
    expect(formatNumber(1234.5, 'en')).toBe('1,234.5');
  });
});

describe('[NFR-023] host time zone independence', () => {
  it('[NFR-023] output does not depend on the host TZ', () => {
    const previous = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati';
    try {
      expect(formatDate(new Date('2026-03-01T00:00:00Z'), 'fr', PARIS)).toBe('01/03/2026');
      expect(formatTime(new Date('2026-03-01T00:00:00Z'), 'fr', PARIS)).toBe('01:00');
      expect(formatDate('2026-03-01', 'en', PARIS)).toBe('01 Mar 2026');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});
