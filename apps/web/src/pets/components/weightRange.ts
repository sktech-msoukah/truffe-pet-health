// Weight range helpers [US-023] [FR-060] [NFR-023]: ranges are calendar dates computed in the owner's zone.
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';

export const WEIGHT_RANGES = ['3m', '1y', 'all'] as const;
export type WeightRange = (typeof WEIGHT_RANGES)[number];

/** `today` minus `months` calendar months, clamped to the end of a shorter month (YYYY-MM-DD). */
export function shiftMonths(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) - months;
  const year = Math.floor(total / 12);
  const month = total % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const pad = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${pad(year, 4)}-${pad(month + 1)}-${pad(Math.min(d, last))}`;
}

/** First included date of a range, or `undefined` for "all". */
export function rangeStart(
  range: WeightRange,
  timeZone: string,
  now: Date = new Date(),
): string | undefined {
  if (range === 'all') return undefined;
  return shiftMonths(todayInZone(timeZone, now), range === '3m' ? 3 : 12);
}
