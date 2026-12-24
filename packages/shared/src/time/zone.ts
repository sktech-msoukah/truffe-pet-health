// Time-zone helpers of 004 (CL-05, CL-18) [FR-091] [FR-101] [NFR-023].
// Local dates are 'YYYY-MM-DD', local times 'HH:MM'. All conversions go through Luxon.
import { DateTime, IANAZone } from 'luxon';
import { isValidLocalDate, todayInZone } from '../pets/dates.ts';

const LOCAL_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** True for an IANA zone name known to the runtime ('Europe/Paris'); rejects 'local', offsets and ''. */
export function isValidZone(zone: string): boolean {
  return typeof zone === 'string' && zone.length > 0 && IANAZone.isValidZone(zone);
}

/** True for 'HH:MM' (00:00 to 23:59). */
export function isValidLocalTime(value: string): boolean {
  return LOCAL_TIME.test(value);
}

function assertZone(zone: string): void {
  if (!isValidZone(zone)) throw new RangeError(`invalid time zone: ${zone}`);
}

/** Today's local date in the owner's zone (CL-05): the existing 003 helper, `todayInZone(zone, now)`. */
export { todayInZone };

/** Adds whole calendar days to a local date (no time zone involved). */
export function addDays(date: string, days: number): string {
  return shiftDate(date, { days });
}

/** Adds calendar units to a local date with Luxon's month-end clamping. */
export function shiftDate(
  date: string,
  amount: { days?: number; weeks?: number; months?: number; years?: number },
): string {
  if (!isValidLocalDate(date)) throw new RangeError(`invalid local date: ${date}`);
  const iso = DateTime.fromISO(date, { zone: 'utc' }).plus(amount).toISODate();
  if (iso === null) throw new RangeError('date out of range');
  return iso;
}

/** Whole days from `a` to `b` (positive when b is after a). */
export function daysBetween(a: string, b: string): number {
  const x = DateTime.fromISO(a, { zone: 'utc' });
  const y = DateTime.fromISO(b, { zone: 'utc' });
  return Math.round(y.diff(x, 'days').days);
}

/**
 * Converts a local wall-clock date and time to a UTC instant (CL-18).
 * - A nonexistent time (spring forward) moves forward by the gap: 02:30 on 2027-03-28 in Paris is 03:30 CEST.
 * - An ambiguous time (fall back) takes the earlier offset: 02:30 on 2027-10-31 in Paris is 02:30 CEST.
 */
export function localToUtc(date: string, time: string, zone: string): Date {
  assertZone(zone);
  if (!isValidLocalDate(date)) throw new RangeError(`invalid local date: ${date}`);
  const m = LOCAL_TIME.exec(time);
  if (m?.[1] === undefined || m[2] === undefined)
    throw new RangeError(`invalid local time: ${time}`);
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const wall = Date.UTC(y, mo - 1, d, Number(m[1]), Number(m[2]));
  const z = IANAZone.create(zone);
  const dayMs = 24 * 3_600_000;
  // Candidate offsets (minutes) on both sides of the wall time; a candidate is valid when it round-trips.
  const offsets = new Set([z.offset(wall - dayMs), z.offset(wall + dayMs)]);
  const valid: number[] = [];
  for (const off of offsets) {
    const instant = wall - off * 60_000;
    if (z.offset(instant) === off) valid.push(instant);
  }
  if (valid.length > 0) return new Date(Math.min(...valid));
  // Gap (the offset grows across it): the offset before the transition moves the time forward by the gap.
  return new Date(wall - Math.min(...offsets) * 60_000);
}
