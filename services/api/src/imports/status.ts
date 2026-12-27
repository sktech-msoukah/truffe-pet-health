// Import status rules (data-model 007 section 2.1, plan D20, CL-25, CL-26) [FR-126] [FR-133] [FR-134] [NFR-034].
// Pure functions: the transitions table, the derived `failed: processing_timeout` (never written by a read path),
// `deletesOn` in the owner's time zone and the `actions` of the view.
import {
  IMPORT_NO_DISCARD_STATUSES,
  IMPORT_TIMING,
  type ImportFailReason,
  type ImportStatus,
} from '@truffe-pet-health/shared/imports/limits';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import type { PlainItem } from '../platform/ddb-errors.ts';

export type ImportAction = 'review' | 'retry' | 'discard' | 'enter_manually' | 'reminders';

/**
 * Stored transitions. Self-transitions are the retry of a derived timeout (`queued`/`processing` -> `queued`) and the
 * lease takeover of a crashed worker (`processing` -> `processing`).
 */
export const IMPORT_TRANSITIONS: Readonly<Record<ImportStatus, readonly ImportStatus[]>> = {
  draft: ['queued', 'failed', 'discarded'],
  queued: ['queued', 'processing', 'failed', 'discarded'],
  processing: [
    'processing',
    'queued',
    'ready_for_review',
    'partially_completed',
    'failed',
    'discarded',
  ],
  ready_for_review: ['confirming', 'discarded'],
  partially_completed: ['queued', 'confirming', 'discarded'],
  failed: ['queued', 'discarded'],
  // `ready_for_review`: a unit failed for good (CR-007-06), the owner fixes the proposal or the group and confirms again
  confirming: ['confirmed', 'ready_for_review', 'partially_completed'],
  confirmed: [],
  discarded: [],
};

export const canTransition = (from: ImportStatus, to: ImportStatus): boolean =>
  IMPORT_TRANSITIONS[from].includes(to);

export interface ImportState {
  status: ImportStatus;
  reason?: ImportFailReason;
  /** True when `failed: processing_timeout` is derived and not stored. */
  derived: boolean;
}

const ts = (value: unknown): number => {
  if (typeof value !== 'string') return NaN;
  return Date.parse(value);
};

/** D20: `queued`/`processing` with no progress for 20 minutes. Falls back to `submittedAt`, then `createdAt`. */
export function isStale(meta: PlainItem, now: Date): boolean {
  if (meta.status !== 'queued' && meta.status !== 'processing') return false;
  const last = [meta.lastProgressAt, meta.submittedAt, meta.createdAt]
    .map(ts)
    .find((n) => !Number.isNaN(n));
  if (last === undefined) return false;
  return now.getTime() - last > IMPORT_TIMING.staleAfterMs;
}

/** Displayed status and reason; a stale in-flight import reads `failed: processing_timeout` without any write. */
export function deriveImportState(meta: PlainItem, now: Date): ImportState {
  const stored = meta.status as ImportStatus;
  if (isStale(meta, now)) return { status: 'failed', reason: 'processing_timeout', derived: true };
  return {
    status: stored,
    ...(typeof meta.reason === 'string' && { reason: meta.reason as ImportFailReason }),
    derived: false,
  };
}

const addDays = (localDate: string, days: number): string => {
  const [y, m, d] = localDate.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
};

/**
 * Local date (owner's zone) on which an unconfirmed import is deleted (FR-134): the creation date plus 30 days (1 day
 * for a draft). Absent once confirmed or discarded.
 */
export function deletesOn(meta: PlainItem, timeZone: string): string | undefined {
  const status = meta.status as ImportStatus;
  if (status === 'confirmed' || status === 'discarded') return undefined;
  const created = ts(meta.createdAt);
  if (Number.isNaN(created)) return undefined;
  const days = status === 'draft' ? 1 : IMPORT_TIMING.unconfirmedTtlSeconds / 86_400;
  return addDays(todayInZone(timeZone, new Date(created)), days);
}

export interface ActionOptions {
  /** A proposal already has a decision: `partially_completed` can no longer be retried (CL-26). */
  hasDecision?: boolean;
  /** Pending reminder proposals exist after confirm. */
  hasPendingReminders?: boolean;
  /** A confirm was aborted after records were written: discard is refused (R-33). */
  partialConfirm?: boolean;
}

/** `actions` of the import view (OpenAPI `ImportView.actions`), from the displayed state. */
export function importActions(state: ImportState, options: ActionOptions = {}): ImportAction[] {
  const out: ImportAction[] = [];
  switch (state.status) {
    case 'ready_for_review':
    case 'confirming':
      out.push('review');
      break;
    case 'partially_completed':
      out.push('review');
      if (options.hasDecision !== true) out.push('retry');
      break;
    case 'failed':
      if (state.reason !== 'upload_missing') out.push('retry');
      out.push('enter_manually');
      break;
    case 'confirmed':
      if (options.hasPendingReminders === true) out.push('reminders');
      break;
    default:
      break;
  }
  if (
    !(IMPORT_NO_DISCARD_STATUSES as readonly string[]).includes(state.status) &&
    options.partialConfirm !== true
  ) {
    if (state.status !== 'discarded') out.push('discard');
  }
  return out;
}

/** The statuses from which a retry is accepted (stored or derived `failed`, `partially_completed`). */
export const canRetry = (state: ImportState, options: ActionOptions = {}): boolean =>
  importActions(state, options).includes('retry');
