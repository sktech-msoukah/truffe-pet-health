// Limits, ranges and rate limits of 004 (spec CL-02, CL-03, CL-07, CL-14; data-model section 2.10) [FR-090] [FR-091]
// [FR-094] [FR-083] [NFR-011]. Pure: no Node-only API, usable by the web app.
import type { RateLimit } from '../identity/limits.ts';
import { daysInMonth } from '../pets/dates.ts';

const HOUR = 3600;

/** Rate-limit scope names (RateLimitWindow PK `RATE#<scope>#<hash>`) of 004. */
export const REMINDER_RATE_SCOPES = {
  /** Every reminder, occurrence and calendar-filter write, per account. */
  writePerAccount: 'reminder-write-sub',
  /** Public unsubscribe route, per source IP. */
  unsubscribePerIp: 'unsubscribe-ip',
} as const;

export const REMINDER_LIMITS = {
  writePerAccount: { limit: 300, windowSec: HOUR },
  unsubscribePerIp: { limit: 30, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;

export const REMINDER_FIELD_LIMITS = {
  titleMax: 120,
  notesMax: 2000,
  skipReasonMax: 200,
  /** Lead times in days (FR-090). */
  leadDays: [0, 1, 3, 7, 14, 30, 60] as const,
  leadDaysMax: 7,
  channelsMax: 2,
  /** `dueDate` window around today in the owner's zone (CL-02). */
  dueDatePastYears: 5,
  dueDateFutureYears: 10,
  /** Earliest `completedOn` (CL-06). */
  completedOnMin: '2000-01-01',
  /** Snooze `until` is after today and at most today + this many days (CL-07). */
  snoozeMaxDays: 365,
  /** Recurrence interval ranges per unit (CL-03). */
  everyMax: { day: 366, week: 52, month: 24, year: 10 },
  /** Interval length in days used by the lead-time check (OQ-2). */
  everyUnitDays: { day: 1, week: 7, month: 28, year: 365 },
  endsAfterMax: 999,
  /** Calendar range (CL-14): `to - from` at most this many days, at most this many items. */
  calendarMaxDays: 92,
  calendarMaxItems: 500,
  calendarFilterMaxPets: 20,
  calendarQueryPetIdsMaxLength: 600,
  calendarQueryCategoriesMaxLength: 120,
  /** Pet colour palette tokens (`petColour` is an index 0 to palette size - 1). */
  petPaletteSize: 8,
  /** Series list size (AP-16). */
  seriesListMax: 200,
  /** History of a series detail. */
  seriesHistoryMax: 50,
  notificationsPageDefault: 20,
  notificationsPageMax: 50,
  notificationsMarkReadMax: 50,
  unsubscribeTokenMin: 20,
  unsubscribeTokenMax: 512,
} as const;

// ---------------------------------------------------------------------------
// Local date arithmetic (pure, 'YYYY-MM-DD')
// ---------------------------------------------------------------------------

const toUtcMs = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
};

/** Whole days from `a` to `b` (b - a) between two valid local dates. */
export function localDaysBetween(a: string, b: string): number {
  return Math.round((toUtcMs(b) - toUtcMs(a)) / 86_400_000);
}

/** `date` plus `days` calendar days. */
export function addLocalDays(date: string, days: number): string {
  return new Date(toUtcMs(date) + days * 86_400_000).toISOString().slice(0, 10);
}

/** `date` plus `years` years, clamping 29 February to 28 February. */
export function addLocalYears(date: string, years: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const year = y + years;
  const day = Math.min(d, daysInMonth(year, m));
  return `${String(year).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Inclusive window of an acceptable `dueDate` for a given local `today` (issue `out_of_range`, CL-02). */
export function dueDateWindow(today: string): { min: string; max: string } {
  return {
    min: addLocalYears(today, -REMINDER_FIELD_LIMITS.dueDatePastYears),
    max: addLocalYears(today, REMINDER_FIELD_LIMITS.dueDateFutureYears),
  };
}

export function isDueDateInWindow(dueDate: string, today: string): boolean {
  const { min, max } = dueDateWindow(today);
  return dueDate >= min && dueDate <= max;
}

/** Issue code of a `completedOn` for a local `today` (CL-06), or undefined when acceptable. */
export function completedOnIssue(
  completedOn: string,
  today: string,
): 'date_in_future' | 'out_of_range' | undefined {
  if (completedOn > today) return 'date_in_future';
  if (completedOn < REMINDER_FIELD_LIMITS.completedOnMin) return 'out_of_range';
  return undefined;
}

/** True when a snooze `until` is after today and at most today + 365 days (CL-07). */
export function isSnoozeUntilInWindow(until: string, today: string): boolean {
  return until > today && localDaysBetween(today, until) <= REMINDER_FIELD_LIMITS.snoozeMaxDays;
}

/** Snooze presets count from today (CL-07). */
export const SNOOZE_PRESET_DAYS = { '1d': 1, '3d': 3, '1w': 7 } as const;
