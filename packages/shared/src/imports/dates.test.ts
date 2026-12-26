import { describe, expect, it } from 'vitest';
import {
  MONTH_TABLES,
  combineConfidence,
  expandTwoDigitYear,
  lowerConfidence,
  parseWrittenDate,
  parseWrittenTime,
} from './dates.ts';

const NOW = new Date('2026-12-26T10:00:00Z');
const ctx = { now: NOW };
const eu = { now: NOW, euPassport: true };

describe('[FR-135] written dates (CL-13)', () => {
  it('[FR-135] "03/04/25" is 3 April 2025 with low confidence (2-digit year, ambiguous)', () => {
    const r = parseWrittenDate('03/04/25', ctx);
    expect(r.date).toBe('2025-04-03');
    expect(r.lowConfidence).toBe(true);
    expect(r.reasons).toEqual(['two_digit_year', 'ambiguous_day_month']);
  });
  it('[FR-135] "21/03/2026" on an EU passport keeps the model confidence', () => {
    const r = parseWrittenDate('21/03/2026', eu);
    expect(r).toEqual({ date: '2026-03-21', lowConfidence: false, reasons: [] });
    expect(combineConfidence('high', r.lowConfidence)).toBe('high');
  });
  it('[FR-135] day and month both <= 12 on a non-EU-passport page is ambiguous; on an EU passport it is not', () => {
    expect(parseWrittenDate('03/04/2025', ctx).lowConfidence).toBe(true);
    expect(parseWrittenDate('03/04/2025', eu).lowConfidence).toBe(false);
    expect(parseWrittenDate('05/05/2025', ctx).lowConfidence).toBe(false);
  });
  it('[FR-131] "31/02/2026" is not readable', () => {
    expect(parseWrittenDate('31/02/2026', ctx).date).toBeUndefined();
    expect(parseWrittenDate('29/02/2025', ctx).date).toBeUndefined();
    expect(parseWrittenDate('29/02/2028', ctx).date).toBe('2028-02-29');
    expect(parseWrittenDate('29/02/2100', ctx).date).toBeUndefined();
    expect(parseWrittenDate('29/02/2000', ctx).date).toBe('2000-02-29');
    expect(parseWrittenDate('31/04/2026', ctx).date).toBeUndefined();
    expect(parseWrittenDate('00/04/2026', ctx).date).toBeUndefined();
    expect(parseWrittenDate('10/13/2026', ctx).date).toBeUndefined();
  });
  it('[FR-135] separators and spaces', () => {
    expect(parseWrittenDate('21.03.2026', ctx).date).toBe('2026-03-21');
    expect(parseWrittenDate('21-03-2026', ctx).date).toBe('2026-03-21');
    expect(parseWrittenDate('21 / 03 / 2026', ctx).date).toBe('2026-03-21');
    expect(parseWrittenDate('21/3/2026', ctx).date).toBe('2026-03-21');
    expect(parseWrittenDate('2026-03-21', ctx)).toEqual({
      date: '2026-03-21',
      lowConfidence: false,
      reasons: [],
    });
  });
  it('[FR-135] 2-digit year pivot: 20YY up to the current year + 1, else 19YY', () => {
    expect(expandTwoDigitYear(25, NOW)).toBe(2025);
    expect(expandTwoDigitYear(27, NOW)).toBe(2027);
    expect(expandTwoDigitYear(28, NOW)).toBe(1928);
    expect(expandTwoDigitYear(99, NOW)).toBe(1999);
  });
  it.each([
    ['3 mars 2026', '2026-03-03'],
    ['1er janvier 2026', '2026-01-01'],
    ['3 March 2026', '2026-03-03'],
    ['3rd of March 2026', '2026-03-03'],
    ['March 3, 2026', '2026-03-03'],
    ['3. März 2026', '2026-03-03'],
    ['3 marzo 2026', '2026-03-03'],
    ['3 febbraio 2026', '2026-02-03'],
    ['3 maart 2026', '2026-03-03'],
    ['3 de março de 2026', '2026-03-03'],
    ['12 déc. 2025', '2025-12-12'],
    ['14-Jan-2026', '2026-01-14'],
    ['5 okt 2025', '2025-10-05'],
    ['7 agosto 2025', '2025-08-07'],
  ])('[FR-135] month name "%s"', (text, expected) => {
    const r = parseWrittenDate(text, ctx);
    expect(r.date).toBe(expected);
    expect(r.lowConfidence).toBe(false);
  });
  it('[FR-135] month name with a 2-digit year is low', () => {
    expect(parseWrittenDate('3 mars 26', ctx)).toEqual({
      date: '2026-03-03',
      lowConfidence: true,
      reasons: ['two_digit_year'],
    });
  });
  it('[FR-131] unknown formats, month names and lengths are not readable', () => {
    for (const t of [
      '',
      'hier',
      '3 smarch 2026',
      'March foo, 2026',
      '03/04/202',
      '2026',
      '1'.repeat(41),
      'smarch 3, 2026',
      '3 mars 202',
    ]) {
      expect(parseWrittenDate(t, ctx).date, t).toBeUndefined();
    }
  });
  it('[FR-135] the month tables agree on every shared key', () => {
    const seen = new Map<string, number>();
    for (const table of Object.values(MONTH_TABLES)) {
      for (const [name, n] of Object.entries(table)) {
        expect(name).toMatch(/^[a-z]+$/);
        const prev = seen.get(name);
        if (prev !== undefined) expect(prev, name).toBe(n);
        seen.set(name, n);
      }
    }
    expect(Object.keys(MONTH_TABLES)).toEqual(['fr', 'en', 'de', 'es', 'it', 'nl', 'pt']);
    for (const [lang, table] of Object.entries(MONTH_TABLES)) {
      expect(new Set(Object.values(table)).size, lang).toBe(12);
    }
  });
  it('[FR-135] antiparasitic time to HH:MM', () => {
    expect(parseWrittenTime('9h30')).toBe('09:30');
    expect(parseWrittenTime('14h')).toBe('14:00');
    expect(parseWrittenTime('09:05')).toBe('09:05');
    expect(parseWrittenTime('9.30')).toBe('09:30');
    expect(parseWrittenTime('9:30 pm')).toBe('21:30');
    expect(parseWrittenTime('12 am')).toBe('00:00');
    expect(parseWrittenTime('12:15 PM')).toBe('12:15');
    expect(parseWrittenTime('25:00')).toBeUndefined();
    expect(parseWrittenTime('10:75')).toBeUndefined();
    expect(parseWrittenTime('13 pm')).toBeUndefined();
    expect(parseWrittenTime('9')).toBeUndefined();
    expect(parseWrittenTime('noon')).toBeUndefined();
  });
  it('[FR-135] the confidence is the lower of the model and the rule', () => {
    expect(combineConfidence('high', true)).toBe('low');
    expect(combineConfidence(undefined, true)).toBe('low');
    expect(combineConfidence('medium', false)).toBe('medium');
    expect(lowerConfidence('high', 'medium')).toBe('medium');
    expect(lowerConfidence('low', 'high')).toBe('low');
    expect(lowerConfidence(undefined, 'high')).toBe('high');
    expect(lowerConfidence('high', undefined)).toBe('high');
  });
});
