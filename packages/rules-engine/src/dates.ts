// Date arithmetic of the engine (spec 009 CL-05, CL-08, CL-09; NFR-023). Rabies arithmetic works on `YYYY-MM-DD` local
// dates only (calendar days, never 24-hour multiples, no zone); instants are used by the travel kinds. Everything goes
// through Luxon, the helpers of `@truffe-pet-health/shared` are re-exported so the engine has one import point.
import { DateTime } from 'luxon';
import { daysBetween, shiftDate } from '@truffe-pet-health/shared/time/zone';

export {
  addDays,
  daysBetween,
  localToUtc,
  shiftDate,
  todayInZone,
} from '@truffe-pet-health/shared/time/zone';

/** Zone of "today" for the rules (CL-08, CL-09, CL-23). */
export const PARIS_ZONE = 'Europe/Paris';

/** `YYYY-MM-DD` strings compare like dates: negative, 0 or positive. */
export function compareDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

export function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

/** First day of a `YYYY-MM` month. */
export function firstDayOfMonth(yearMonth: string): string {
  return `${yearMonth}-01`;
}

/** Adds calendar months with Luxon's month-end clamping (31 Aug + 6 months = 28 Feb). */
export function addMonths(date: string, months: number): string {
  return shiftDate(date, { months });
}

/** Whole days between two local dates, `from` to `to` (negative when `to` is earlier). */
export function ageInDays(from: string, to: string): number {
  return daysBetween(from, to);
}

/** Whole weeks, rounded down, never negative. */
export function wholeWeeks(days: number): number {
  return Math.max(0, Math.floor(days / 7));
}

const INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;

/**
 * Parses an ISO 8601 instant that carries `Z` or an offset. A string without one would be read in the host's zone
 * (the Lambda or CI `TZ`), which breaks purity (NFR-023): it is rejected with a `RangeError`.
 */
export function parseInstant(instant: string): DateTime {
  if (!INSTANT_PATTERN.test(instant)) {
    throw new RangeError(`instant without Z or offset: ${instant}`);
  }
  const dt = DateTime.fromISO(instant, { setZone: true });
  if (!dt.isValid) throw new RangeError(`invalid instant: ${instant}`);
  return dt;
}

/** Real elapsed hours between two instants (ISO 8601, `Z` or offset): DST changes count as they happened. */
export function elapsedHours(fromInstant: string, toInstant: string): number {
  return (parseInstant(toInstant).toMillis() - parseInstant(fromInstant).toMillis()) / 3_600_000;
}

/** Local date (`YYYY-MM-DD`) of an instant seen in a zone. */
export function localDateOfInstant(instant: string, zone: string): string {
  const d = parseInstant(instant).setZone(zone).toISODate();
  if (d === null) throw new RangeError(`invalid instant: ${instant}`);
  return d;
}

/** ISO 8601 UTC instant (`...Z`, millisecond precision) of a JS date. */
export function toIsoInstant(d: Date): string {
  return d.toISOString();
}
