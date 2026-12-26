// Dose arithmetic of medication courses (005 CL-08, CL-09; data-model §5.1) [FR-070] [FR-071] [FR-072] [FR-076] [NFR-023].
// Pure, no I/O. A dose is identified by its 1-based `seq`; local dates are 'YYYY-MM-DD', times 'HH:MM'.
// Dose times are wall-clock: DST never shifts them here. The send instant goes through `localToUtc` (CL-18).
import { DateTime } from 'luxon';
import { SLOT_MINUTES, slotFloor } from '../model/keys.ts';
import { addDays, daysBetween, localToUtc, shiftDate, todayInZone } from './zone.ts';

// Single source of the schedule and course-end types: the Zod schemas of api/reminders.ts and api/records.ts are
// checked against them at compile time (plain arrays so that the inferred schema output is identical).
export type DoseSchedule =
  | { kind: 'times'; times: string[] }
  | { kind: 'every_hours'; every: number; firstTime: string }
  | { kind: 'weekdays'; days: number[]; times: string[] };

export type CourseEnd =
  { type: 'until'; date: string } | { type: 'days'; count: number } | { type: 'ongoing' };

export interface DoseSlot {
  /** Local date. */
  dueDate: string;
  /** Local time 'HH:MM'. */
  dueTime: string;
}

export interface DoseItem extends DoseSlot {
  seq: number;
}

/** Hard limits (CL-08). */
export const MAX_DOSES_PER_DAY = 12;
export const MIN_DOSE_SPACING_MINUTES = 30;
/** Horizon of an `ongoing` course when expanding (months after the first day of the range). */
export const ONGOING_HORIZON_MONTHS = 24;
const DEFAULT_CAP = 500;
const MINUTES_PER_DAY = 1440;

const pad = (n: number): string => String(n).padStart(2, '0');
const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMinutes = (m: number): string => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

/** ISO weekday (1 = Monday ... 7 = Sunday) of a local date. */
export function isoWeekday(date: string): number {
  const wd = DateTime.fromISO(date, { zone: 'utc' }).weekday;
  if (!Number.isInteger(wd)) throw new RangeError(`invalid local date: ${date}`);
  return wd;
}

const sortedTimes = (times: readonly string[]): string[] => [...times].sort();
const sortedDays = (days: readonly number[]): number[] => [...days].sort((a, b) => a - b);

/**
 * Upper bound of doses on one day of the given ISO weekday (all days for `times`; the listed days for `weekdays`;
 * for `every_hours` the most doses any day can hold, derived from the wall-clock sequence).
 */
export function slotsPerDay(schedule: DoseSchedule, weekday: number): number {
  switch (schedule.kind) {
    case 'times':
      return schedule.times.length;
    case 'weekdays':
      return schedule.days.includes(weekday) ? schedule.times.length : 0;
    case 'every_hours':
      return Math.ceil(MINUTES_PER_DAY / (schedule.every * 60));
  }
}

/**
 * Last local day of a course: `until` -> its date, `days` -> start + count - 1, `ongoing` -> null.
 */
export function courseLastDay(start: string, end: CourseEnd): string | null {
  switch (end.type) {
    case 'until':
      return end.date;
    case 'days':
      return addDays(start, end.count - 1);
    case 'ongoing':
      return null;
  }
}

function mondayOf(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/** Doses (not days) inside the first, partial week: days on or after the start weekday. */
function firstWeekDays(days: readonly number[], startWeekday: number): number[] {
  return sortedDays(days).filter((d) => d >= startWeekday);
}

/**
 * Slot of dose `seq` (1-based), or null when `seq` is not a positive integer or its date is after `courseEnd`
 * (the last local day, or `stoppedOn`; undefined/null = no end).
 */
export function doseSlot(
  schedule: DoseSchedule,
  start: string,
  seq: number,
  courseEnd?: string | null,
): DoseSlot | null {
  if (!Number.isInteger(seq) || seq < 1) return null;
  let slot: DoseSlot;
  switch (schedule.kind) {
    case 'times': {
      const times = sortedTimes(schedule.times);
      const n = times.length;
      slot = {
        dueDate: addDays(start, Math.floor((seq - 1) / n)),
        dueTime: times[(seq - 1) % n]!,
      };
      break;
    }
    case 'every_hours': {
      const m = toMinutes(schedule.firstTime) + (seq - 1) * schedule.every * 60;
      slot = {
        dueDate: addDays(start, Math.floor(m / MINUTES_PER_DAY)),
        dueTime: fromMinutes(m % MINUTES_PER_DAY),
      };
      break;
    }
    case 'weekdays': {
      const times = sortedTimes(schedule.times);
      const n = times.length;
      const days = sortedDays(schedule.days);
      const monday = mondayOf(start);
      const firstDays = firstWeekDays(days, isoWeekday(start));
      const firstCount = firstDays.length * n;
      let week: number;
      let dayList: number[];
      let idx: number;
      if (seq <= firstCount) {
        week = 0;
        dayList = firstDays;
        idx = seq - 1;
      } else {
        const rest = seq - firstCount - 1;
        const perWeek = days.length * n;
        week = 1 + Math.floor(rest / perWeek);
        dayList = days;
        idx = rest % perWeek;
      }
      slot = {
        dueDate: addDays(monday, week * 7 + dayList[Math.floor(idx / n)]! - 1),
        dueTime: times[idx % n]!,
      };
      break;
    }
  }
  if (courseEnd !== undefined && courseEnd !== null && slot.dueDate > courseEnd) return null;
  return slot;
}

/** Number of listed days in week `w` (0 = the start's week) strictly before ISO weekday `wd`. */
function daysBefore(days: readonly number[], startWeekday: number, w: number, wd: number): number {
  const sorted = sortedDays(days);
  if (w === 0) return sorted.filter((d) => d >= startWeekday && d < wd).length;
  return sorted.filter((d) => d < wd).length;
}

/**
 * First seq whose local date is on or after `date`, in O(1) (not bounded by the course end: check with `doseSlot`).
 */
export function firstSeqOnOrAfter(schedule: DoseSchedule, start: string, date: string): number {
  if (date <= start) return 1;
  const offset = daysBetween(start, date);
  switch (schedule.kind) {
    case 'times':
      return offset * schedule.times.length + 1;
    case 'every_hours': {
      const e = schedule.every * 60;
      const f = toMinutes(schedule.firstTime);
      return Math.max(1, Math.ceil((offset * MINUTES_PER_DAY - f) / e) + 1);
    }
    case 'weekdays': {
      const n = schedule.times.length;
      const sw = isoWeekday(start);
      const firstCount = firstWeekDays(schedule.days, sw).length;
      const w = Math.floor(daysBetween(mondayOf(start), date) / 7);
      const wd = isoWeekday(date);
      const before =
        w === 0
          ? daysBefore(schedule.days, sw, 0, wd)
          : firstCount + (w - 1) * schedule.days.length + daysBefore(schedule.days, sw, w, wd);
      return before * n + 1;
    }
  }
}

/**
 * Slots with a local date in `[from, to]`, in order. `courseEnd` is the last local day (null/undefined = ongoing,
 * expanded at most 24 months after the first day of the range). At most `cap` items.
 */
export function expandDoses(
  schedule: DoseSchedule,
  start: string,
  courseEnd: string | null | undefined,
  from: string,
  to: string,
  cap: number = DEFAULT_CAP,
): DoseItem[] {
  const lower = from < start ? start : from;
  let upper = courseEnd !== undefined && courseEnd !== null && courseEnd < to ? courseEnd : to;
  if (courseEnd === undefined || courseEnd === null) {
    const horizon = shiftDate(lower, { months: ONGOING_HORIZON_MONTHS });
    if (horizon < upper) upper = horizon;
  }
  const out: DoseItem[] = [];
  if (lower > upper) return out;
  let seq = firstSeqOnOrAfter(schedule, start, lower);
  while (out.length < cap) {
    const slot = doseSlot(schedule, start, seq, upper);
    if (slot === null) break;
    out.push({ seq, ...slot });
    seq += 1;
  }
  return out;
}

/** Send slot (UTC 'YYYY-MM-DDTHH:MM', `slotFloor` format) of a dose without the strictly-increasing guarantee. */
const rawSendSlotMs = (
  schedule: DoseSchedule,
  start: string,
  seq: number,
  zone: string,
): number => {
  const slot = doseSlot(schedule, start, seq);
  if (slot === null) throw new RangeError(`invalid dose seq: ${seq}`);
  return Date.parse(`${slotFloor(localToUtc(slot.dueDate, slot.dueTime, zone))}:00Z`);
};

/**
 * Send slot of dose `seq` (data-model §5.1, T002 A3): strictly increasing by seq, so the chain never skips or inverts
 * a dose. `sendSlot(seq) = max(slotFloor(localToUtc(doseSlot(seq))), sendSlot(seq - 1) + 5 min)`, computed from the
 * first dose of the same local day (at most 12 steps). On a spring-forward night the displayed `dueTime` is unchanged;
 * only the notification is late. Returns a slot string of the `slotFloor` format.
 */
export function doseSendSlot(
  schedule: DoseSchedule,
  start: string,
  seq: number,
  zone: string,
): string {
  const slot = doseSlot(schedule, start, seq);
  if (slot === null) throw new RangeError(`invalid dose seq: ${seq}`);
  const first = Math.min(seq, firstSeqOnOrAfter(schedule, start, slot.dueDate));
  let ms = rawSendSlotMs(schedule, start, first, zone);
  for (let k = first + 1; k <= seq; k += 1) {
    ms = Math.max(rawSendSlotMs(schedule, start, k, zone), ms + SLOT_MINUTES * 60_000);
  }
  return slotFloor(new Date(ms));
}

/**
 * First seq whose send slot (`doseSendSlot`) is after the slot of `instant`, or null when the course has no such dose
 * (used by the chain, 005-J, 005-K, 005-L).
 */
export function firstSeqAfter(
  schedule: DoseSchedule,
  start: string,
  courseEnd: string | null | undefined,
  instant: Date,
  zone: string,
): number | null {
  const instantSlot = slotFloor(instant);
  const today = todayInZone(zone, instant);
  // One day back: a dose of the previous local day can never be after the instant, but the guard is cheap.
  let seq = firstSeqOnOrAfter(schedule, start, addDays(today, -1));
  for (let i = 0; i < 1000; i += 1) {
    if (doseSlot(schedule, start, seq, courseEnd) === null) return null;
    if (doseSendSlot(schedule, start, seq, zone) > instantSlot) return seq;
    seq += 1;
  }
  return null;
}
