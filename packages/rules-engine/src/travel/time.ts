// Zone-aware time helpers of the travel kinds (Luxon). Elapsed hours are real hours: the DST change of the
// destination zone never shifts a window [NFR-023].
import { DateTime } from 'luxon';
import { parseInstant } from '../dates.ts';

const HOUR_MS = 3_600_000;

export function entryDateTime(entryLocal: string, zone: string): DateTime {
  const dt = DateTime.fromISO(entryLocal, { zone });
  if (!dt.isValid) throw new Error(`invalid entry time ${entryLocal} in zone ${zone}`);
  // CL-06 (CR-08): an ambiguous local time (DST fall-back) means the EARLIER instant. Luxon picks the earlier one
  // for a plain local time today, but make it explicit for a local time without offset.
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(entryLocal)) {
    const earlier = dt.minus({ hours: 1 });
    if (
      earlier.offset > dt.offset &&
      earlier.toFormat("yyyy-MM-dd'T'HH:mm") === dt.toFormat("yyyy-MM-dd'T'HH:mm")
    ) {
      return earlier;
    }
  }
  return dt;
}

export function toInstant(ms: number): string {
  return DateTime.fromMillis(ms, { zone: 'utc' }).toISO({ suppressMilliseconds: true })!;
}

export function instantMs(iso: string): number {
  return parseInstant(iso).toMillis();
}

export function hoursBetween(fromMs: number, toMs: number): number {
  return Math.round(((toMs - fromMs) / HOUR_MS) * 100) / 100;
}

export function hoursToMs(hours: number): number {
  return hours * HOUR_MS;
}

export function localDate(ms: number, zone: string): string {
  return DateTime.fromMillis(ms, { zone }).toISODate()!;
}

/** Whole days from `a` to `b` (both `YYYY-MM-DD`). */
export function daysBetween(a: string, b: string): number {
  const x = DateTime.fromISO(a, { zone: 'utc' });
  const y = DateTime.fromISO(b, { zone: 'utc' });
  return Math.round(y.diff(x, 'days').days);
}

/** Last day of a `YYYY-MM` month. */
export function endOfMonth(month: string): string {
  return DateTime.fromISO(`${month}-01`, { zone: 'utc' }).endOf('month').toISODate()!;
}

/** `YYYY-MM-DD` minus `days` calendar days. */
export function minusDays(date: string, days: number): string {
  return DateTime.fromISO(date, { zone: 'utc' }).minus({ days }).toISODate()!;
}
