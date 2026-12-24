// Occurrence states (CL-05) [FR-092] [NFR-023]. Date-based, computed in the owner's zone.
import { daysBetween } from './zone.ts';

export type StoredOccurrenceState = 'pending' | 'done' | 'skipped' | 'cancelled';
export type DisplayState =
  'scheduled' | 'due_soon' | 'due_today' | 'overdue' | 'done' | 'skipped' | 'cancelled';

/** "Due soon" window in days after today (FR-092). */
export const DUE_SOON_DAYS = 7;

export interface StateInput {
  state: StoredOccurrenceState;
  dueDate: string;
  snoozedUntil?: string | null | undefined;
}

/** done, skipped and cancelled are stored; a pending one is derived from its date against `today`. */
export function occurrenceState(occ: StateInput, today: string): DisplayState {
  if (occ.state !== 'pending') return occ.state;
  const diff = daysBetween(today, occ.dueDate);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'due_today';
  return diff <= DUE_SOON_DAYS ? 'due_soon' : 'scheduled';
}

/** Separate flag: snoozed while `snoozedUntil > today` (the due date and the state do not change). */
export function isSnoozed(occ: StateInput, today: string): boolean {
  return (
    occ.state === 'pending' &&
    typeof occ.snoozedUntil === 'string' &&
    occ.snoozedUntil !== '' &&
    occ.snoozedUntil > today
  );
}
