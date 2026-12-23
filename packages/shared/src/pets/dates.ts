// Local calendar date helpers of 003 (CL-04, CL-14) [FR-048] [FR-059] [NFR-023].
// Local dates are 'YYYY-MM-DD'; "today" is always computed in the owner's PROFILE time zone.

const LOCAL_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_MONTH = /^(\d{4})-(\d{2})$/;

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** True for a real calendar date written 'YYYY-MM-DD' (rejects 2023-02-29, 2024-13-01). */
export function isValidLocalDate(value: string): boolean {
  const m = LOCAL_DATE.exec(value);
  if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** True for a real 'YYYY-MM'. */
export function isValidYearMonth(value: string): boolean {
  const m = YEAR_MONTH.exec(value);
  if (m?.[1] === undefined || m[2] === undefined) return false;
  const month = Number(m[2]);
  return Number(m[1]) >= 1 && month >= 1 && month <= 12;
}

/** Today's local date in an IANA zone ('YYYY-MM-DD'). `now` is injectable for tests. */
export function todayInZone(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Lexicographic comparison is valid on zero-padded local dates. Negative, 0 or positive. */
export function compareLocalDate(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True when `date` ('YYYY-MM-DD') is after `today`. */
export function isAfterToday(date: string, today: string): boolean {
  return date > today;
}

/** True when a 'YYYY-MM' month is after the month of `today`. */
export function isMonthAfterToday(month: string, today: string): boolean {
  return month > today.slice(0, 7);
}
