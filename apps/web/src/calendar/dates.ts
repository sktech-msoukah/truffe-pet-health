// Pure local-date helpers of the calendar [US-031] [FR-083] [FR-084]. Dates are `YYYY-MM-DD` strings:
// no time zone arithmetic, so DST never shifts a day.
import { addLocalDays, localDaysBetween } from '@truffe-pet-health/shared/reminders/limits';

export { addLocalDays, localDaysBetween };

export type CalendarView = 'month' | 'week' | 'agenda';
export const CALENDAR_VIEWS: readonly CalendarView[] = ['month', 'week', 'agenda'];

/** Agenda window in days (within the 92-day API limit). */
export const AGENDA_DAYS = 30;
/** The month grid always shows 6 weeks, so the grid never changes height (NFR-002). */
export const MONTH_WEEKS = 6;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isLocalDate(value: string | null | undefined): value is string {
  if (!value || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Device-local today, used until the server `today` (account zone) is known. */
export function deviceToday(): string {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 0 = Monday ... 6 = Sunday. */
export function weekdayIndex(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

export function mondayOf(date: string): string {
  return addLocalDays(date, -weekdayIndex(date));
}

export function firstOfMonth(date: string): string {
  return `${date.slice(0, 8)}01`;
}

/** `date` plus `months` months, the day clamped to the target month length. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${p(year, 4)}-${p(month)}-${p(Math.min(d, last))}`;
}

export interface DateRange {
  from: string;
  to: string;
}

/** Fetch window of a view around the anchor date. */
export function rangeOf(view: CalendarView, anchor: string): DateRange {
  if (view === 'month') {
    const from = mondayOf(firstOfMonth(anchor));
    return { from, to: addLocalDays(from, MONTH_WEEKS * 7 - 1) };
  }
  if (view === 'week') {
    const from = mondayOf(anchor);
    return { from, to: addLocalDays(from, 6) };
  }
  return { from: anchor, to: addLocalDays(anchor, AGENDA_DAYS - 1) };
}

export function shiftAnchor(view: CalendarView, anchor: string, direction: 1 | -1): string {
  if (view === 'month') return addMonths(anchor, direction);
  if (view === 'week') return addLocalDays(anchor, 7 * direction);
  return addLocalDays(anchor, AGENDA_DAYS * direction);
}

/** The days of a range, in order. */
export function daysOf(range: DateRange): string[] {
  const count = localDaysBetween(range.from, range.to) + 1;
  return Array.from({ length: count }, (_, i) => addLocalDays(range.from, i));
}
