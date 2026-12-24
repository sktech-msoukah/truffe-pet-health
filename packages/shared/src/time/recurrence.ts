// Recurrence of 004 (CL-03, CL-04) [FR-091] [NFR-023]. Pure functions, no I/O.
// Occurrence `seq` (1-based) is computed FROM THE ANCHOR with Luxon clamping, never chained:
// 2027-01-31 monthly gives 02-28, 03-31, 04-30; 2028-02-29 yearly gives 2029-02-28 ... 2032-02-29.
import { shiftDate } from './zone.ts';

export type RecurrenceUnit = 'days' | 'weeks' | 'months' | 'years';

export type RecurrenceEnd =
  { type: 'never' } | { type: 'after'; count: number } | { type: 'on'; date: string };

export type Recurrence =
  { type: 'none' } | { type: 'every'; every: number; unit: RecurrenceUnit; ends: RecurrenceEnd };

/** Horizon of projected occurrences, in months after today (OQ-12). */
export const HORIZON_MONTHS = 24;
/** Upper bound of items returned by `expandSeries` (CL-14). */
export const MAX_EXPANDED_ITEMS = 500;

export interface SeriesSchedule {
  /** Due date of `anchorSeq` ('YYYY-MM-DD'). */
  anchorDate: string;
  /** Seq (1-based) that sits on `anchorDate`. */
  anchorSeq: number;
  recurrence: Recurrence;
  /** The series stops before this seq (split, CL-09). */
  endsBeforeSeq?: number;
}

export interface SeriesOccurrence {
  seq: number;
  dueDate: string;
}

/** Interval length in days used by the lead-time rule (CL-03, OQ-2). */
export function intervalDays(recurrence: Recurrence): number | null {
  if (recurrence.type === 'none') return null;
  const { every, unit } = recurrence;
  const factor = { days: 1, weeks: 7, months: 28, years: 365 }[unit];
  return every * factor;
}

/** True when every lead day is strictly shorter than the interval (CL-03 `lead_exceeds_interval`). */
export function leadsFitInterval(leadDays: readonly number[], recurrence: Recurrence): boolean {
  const interval = intervalDays(recurrence);
  return interval === null || leadDays.every((d) => d < interval);
}

/** Due date of `seq`, or null when the rules (none, ends, endsBeforeSeq) exclude it. */
export function occurrenceDate(schedule: SeriesSchedule, seq: number): string | null {
  const { recurrence, anchorDate, anchorSeq, endsBeforeSeq } = schedule;
  if (!Number.isInteger(seq) || seq < anchorSeq) return null;
  if (endsBeforeSeq !== undefined && seq >= endsBeforeSeq) return null;
  if (recurrence.type === 'none') return seq === anchorSeq ? anchorDate : null;
  if (recurrence.ends.type === 'after' && seq > recurrence.ends.count) return null;
  const k = seq - anchorSeq;
  const date = shiftDate(anchorDate, { [recurrence.unit]: k * recurrence.every });
  if (recurrence.ends.type === 'on' && date > recurrence.ends.date) return null;
  return date;
}

export interface ExpandOptions {
  /** Today in the owner's zone; bounds the 24-month horizon. */
  today: string;
  /** First seq to consider (typically currentSeq + 1); default `anchorSeq`. */
  startSeq?: number;
  /** Seqs already stored (history, overrides) that are skipped. */
  materialisedSeqs?: ReadonlySet<number>;
  /** Maximum items (default and cap: 500). */
  limit?: number;
}

/** Projected occurrences with `from <= dueDate <= to` (inclusive), within the end rules and the horizon. */
export function expandSeries(
  schedule: SeriesSchedule,
  from: string,
  to: string,
  options: ExpandOptions,
): SeriesOccurrence[] {
  const limit = Math.min(options.limit ?? MAX_EXPANDED_ITEMS, MAX_EXPANDED_ITEMS);
  const horizon = shiftDate(options.today, { months: HORIZON_MONTHS });
  const last = to < horizon ? to : horizon;
  const out: SeriesOccurrence[] = [];
  let seq = Math.max(options.startSeq ?? schedule.anchorSeq, schedule.anchorSeq);
  for (;;) {
    const date = occurrenceDate(schedule, seq);
    if (date === null || date > last || out.length >= limit) break;
    if (date >= from && options.materialisedSeqs?.has(seq) !== true)
      out.push({ seq, dueDate: date });
    seq += 1;
  }
  return out;
}

export interface NextOccurrence {
  seq: number;
  dueDate: string;
  /** True when the schedule restarts from a completion date (the new anchor is this occurrence). */
  reanchored: boolean;
}

/**
 * The occurrence following `seq`, or null when the series ends (CL-03, CL-06, CL-08).
 * Without `completedOn` the next date comes from the anchor schedule ("repeat from due date", or a skip).
 * With `completedOn` ("repeat from completion date") the next date is `completedOn + interval`, and the
 * caller stores it as the new anchor of seq + 1 (`reanchored: true`).
 */
export function nextAfter(
  schedule: SeriesSchedule,
  seq: number,
  completedOn?: string,
): NextOccurrence | null {
  const { recurrence, endsBeforeSeq } = schedule;
  if (recurrence.type === 'none') return null;
  const next = seq + 1;
  if (endsBeforeSeq !== undefined && next >= endsBeforeSeq) return null;
  if (recurrence.ends.type === 'after' && next > recurrence.ends.count) return null;
  if (completedOn === undefined) {
    const dueDate = occurrenceDate(schedule, next);
    return dueDate === null ? null : { seq: next, dueDate, reanchored: false };
  }
  const dueDate = shiftDate(completedOn, { [recurrence.unit]: recurrence.every });
  if (recurrence.ends.type === 'on' && dueDate > recurrence.ends.date) return null;
  return { seq: next, dueDate, reanchored: true };
}
