// Status per valence (CL-06, FR-066). Pure: `today` is the owner's local date (YYYY-MM-DD), injected by the caller.
import { DateTime } from 'luxon';
import { RECORD_LIMITS } from './limits.ts';

/** Single source: `RECORD_LIMITS.expiringDays` (CL-06). */
export const EXPIRING_WINDOW_DAYS = RECORD_LIMITS.expiringDays;

export interface VaccinationLike {
  recordId: string;
  /** Vaccination date, YYYY-MM-DD. */
  date: string;
  valences: readonly string[];
  otherLabel?: string | undefined;
  /** YYYY-MM-DD */
  validUntil?: string | undefined;
}

export type VaccinationStatusValue = 'no_end_date' | 'expired' | 'expiring' | 'up_to_date';

export interface ValenceStatus {
  valence: string;
  /** Only for the `other` valence, one entry per distinct label. */
  otherLabel?: string;
  status: VaccinationStatusValue;
  recordId: string;
  validUntil?: string;
  /** Only when `status` is `expiring`. */
  daysLeft?: number;
}

/** Latest first by date, then recordId (descending). */
function compareDesc(a: VaccinationLike, b: VaccinationLike): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.recordId === b.recordId) return 0;
  return a.recordId < b.recordId ? 1 : -1;
}

function daysBetween(from: string, to: string): number {
  const a = DateTime.fromISO(from, { zone: 'utc' }).startOf('day');
  const b = DateTime.fromISO(to, { zone: 'utc' }).startOf('day');
  return Math.round(b.diff(a, 'days').days);
}

function statusOf(
  latest: VaccinationLike,
  today: string,
): Pick<ValenceStatus, 'status' | 'validUntil' | 'daysLeft'> {
  const validUntil = latest.validUntil;
  if (!validUntil) return { status: 'no_end_date' };
  if (validUntil < today) return { status: 'expired', validUntil };
  const daysLeft = daysBetween(today, validUntil);
  if (daysLeft <= EXPIRING_WINDOW_DAYS) return { status: 'expiring', validUntil, daysLeft };
  return { status: 'up_to_date', validUntil };
}

/**
 * For each valence present in at least one vaccination, the latest vaccination containing it decides.
 * `other` is listed once per distinct `otherLabel` (or once, unlabelled). `species` is accepted for the
 * contract signature: valences never recorded are simply not listed, whatever the species.
 */
export function vaccinationStatus(
  records: readonly VaccinationLike[],
  species: string,
  today: string,
): ValenceStatus[] {
  void species;
  const sorted = [...records].sort(compareDesc);
  const seen = new Set<string>();
  const out: ValenceStatus[] = [];
  for (const rec of sorted) {
    for (const valence of rec.valences) {
      const trimmed = valence === 'other' ? rec.otherLabel?.trim() : undefined;
      const label = trimmed === '' ? undefined : trimmed;
      const key = valence === 'other' ? `other#${label ?? ''}` : valence;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry: ValenceStatus = { valence, ...statusOf(rec, today), recordId: rec.recordId };
      if (label) entry.otherLabel = label;
      out.push(entry);
    }
  }
  return out;
}
