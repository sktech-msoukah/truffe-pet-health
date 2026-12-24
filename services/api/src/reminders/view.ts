// Mappers of the reminder domain: stored items -> contract views (CL-02, CL-05, CL-14, CL-16) [FR-086] [FR-090]
// [FR-092] [NFR-023]. Pure: no I/O. The stored recurrence keeps the schema form (`unit: 'month'`); the shared time
// module works with plural units, `seriesSchedule` converts.
import type {
  OccurrenceDetail,
  OccurrenceView,
  RecordPrefill,
  ReminderSeriesView,
} from '@truffe-pet-health/shared/api/reminders';
import { REMINDER_FIELD_LIMITS } from '@truffe-pet-health/shared/reminders/limits';
import { encodeOccurrenceRef } from '@truffe-pet-health/shared/model/keys';
import {
  isSnoozed,
  occurrenceState,
  type Recurrence,
  type SeriesSchedule,
} from '@truffe-pet-health/shared/time/index';
import type { PlainItem } from '../platform/ddb-errors.ts';

type Contract<T> = T;
export type OccurrenceActionName = OccurrenceDetail['actions'][number];

const UNIT: Record<string, 'days' | 'weeks' | 'months' | 'years'> = {
  day: 'days',
  week: 'weeks',
  month: 'months',
  year: 'years',
};

/** DocumentClient returns a String Set as a `Set`, a list as an array. */
export const asArray = <T = string>(value: unknown): T[] =>
  value instanceof Set ? ([...value] as T[]) : Array.isArray(value) ? (value as T[]) : [];

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

// ---------------------------------------------------------------------------
// Colours (CL-14)
// ---------------------------------------------------------------------------

/** Pet colour token index: the creation order of the active pets, cycling after 8. */
export const petColourIndex = (position: number): number =>
  ((position % REMINDER_FIELD_LIMITS.petPaletteSize) + REMINDER_FIELD_LIMITS.petPaletteSize) %
  REMINDER_FIELD_LIMITS.petPaletteSize;

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------

export type StoredRecurrence =
  | { type: 'none' }
  | {
      type: 'every';
      every: number;
      unit: 'day' | 'week' | 'month' | 'year';
      ends: { type: 'never' } | { type: 'after'; count: number } | { type: 'on'; date: string };
    };

const storedRecurrence = (item: PlainItem): StoredRecurrence =>
  (item.recurrence as StoredRecurrence | undefined) ?? { type: 'none' };

/** Recurrence in the shape of the shared time module. */
export function toTimeRecurrence(recurrence: StoredRecurrence): Recurrence {
  if (recurrence.type === 'none') return { type: 'none' };
  return {
    type: 'every',
    every: recurrence.every,
    unit: UNIT[recurrence.unit] ?? 'days',
    ends: recurrence.ends,
  };
}

/** Schedule of a stored series for `expandSeries`, `nextAfter` and `occurrenceDate`. */
export function seriesSchedule(series: PlainItem): SeriesSchedule {
  return {
    anchorDate: String(series.anchorDate),
    anchorSeq: Number(series.anchorSeq),
    recurrence: toTimeRecurrence(storedRecurrence(series)),
    ...(typeof series.endsBeforeSeq === 'number' ? { endsBeforeSeq: series.endsBeforeSeq } : {}),
  };
}

export const seriesIdOf = (series: PlainItem): string => String(series.SK).slice('RSER#'.length);

export function toSeriesView(item: PlainItem): ReminderSeriesView {
  const recurrence = storedRecurrence(item);
  const view: Contract<ReminderSeriesView> = {
    seriesId: seriesIdOf(item),
    petId: String(item.petId),
    kind: 'reminder',
    title: String(item.title),
    category: item.category as ReminderSeriesView['category'],
    anchorDate: String(item.anchorDate),
    recurrence,
    repeatFrom: (item.repeatFrom as ReminderSeriesView['repeatFrom'] | undefined) ?? 'completion',
    leadDays: asArray<number>(item.leadDays) as ReminderSeriesView['leadDays'],
    channels: asArray(item.channels).sort() as ReminderSeriesView['channels'],
    state: item.state as ReminderSeriesView['state'],
    recurring: recurrence.type === 'every',
    version: Number(item.version),
    createdAt: String(item.createdAt),
    updatedAt: String(item.updatedAt),
  };
  const dueTime = str(item.dueTime);
  if (dueTime !== undefined) view.dueTime = dueTime;
  const notes = str(item.notes);
  if (notes !== undefined) view.notes = notes;
  const source = str(item.sourceRecordId);
  if (source !== undefined) view.sourceRecordId = source;
  const split = item.splitFrom as { seriesId?: string; seq?: number } | undefined;
  if (split?.seriesId !== undefined && split.seq !== undefined)
    view.splitFrom = { seriesId: split.seriesId, seq: split.seq };
  return view;
}

// ---------------------------------------------------------------------------
// Occurrences
// ---------------------------------------------------------------------------

export const occurrenceRefOf = (
  item: PlainItem,
): { petId: string; seriesId: string; seq: number } => ({
  petId: String(item.petId),
  seriesId: String(item.seriesId),
  seq: Number(item.seq),
});

export const occurrenceIdOf = (item: PlainItem): string =>
  encodeOccurrenceRef(occurrenceRefOf(item));

const OVERRIDE_ORDER = ['dueDate', 'dueTime', 'title', 'notes'];

/**
 * Stored occurrence -> view. `today` is the date in the owner's zone (CL-05). `series` supplies the notes that the
 * occurrence does not override.
 */
export function toOccurrenceView(
  item: PlainItem,
  today: string,
  series?: PlainItem,
): OccurrenceView {
  const state = item.state as 'pending' | 'done' | 'skipped' | 'cancelled';
  const dueDate = String(item.dueDate);
  const snoozedUntil = str(item.snoozedUntil);
  const stateInput = { state, dueDate, snoozedUntil: snoozedUntil ?? null };
  const view: Contract<OccurrenceView> = {
    occurrenceId: occurrenceIdOf(item),
    seriesId: String(item.seriesId),
    petId: String(item.petId),
    seq: Number(item.seq),
    title: String(item.title),
    category: item.category as OccurrenceView['category'],
    dueDate,
    state: occurrenceState(stateInput, today),
    snoozed: isSnoozed(stateInput, today),
    projected: false,
    version: Number(item.version),
  };
  const dueTime = str(item.dueTime);
  if (dueTime !== undefined) view.dueTime = dueTime;
  if (snoozedUntil !== undefined) view.snoozedUntil = snoozedUntil;
  const completedOn = str(item.completedOn);
  if (completedOn !== undefined) view.completedOn = completedOn;
  const skipReason = str(item.skipReason);
  if (skipReason !== undefined) view.skipReason = skipReason;
  const notes = str(item.notes) ?? (series === undefined ? undefined : str(series.notes));
  if (notes !== undefined) view.notes = notes;
  const overrides = asArray(item.overrides).sort(
    (a, b) => OVERRIDE_ORDER.indexOf(a) - OVERRIDE_ORDER.indexOf(b),
  );
  if (overrides.length > 0) view.overrides = overrides as NonNullable<OccurrenceView['overrides']>;
  return view;
}

/** A projected occurrence (not stored): version 0, state from its date. */
export function toProjectedView(
  series: PlainItem,
  seq: number,
  dueDate: string,
  today: string,
): OccurrenceView {
  const view: OccurrenceView = {
    occurrenceId: encodeOccurrenceRef({
      petId: String(series.petId),
      seriesId: seriesIdOf(series),
      seq,
    }),
    seriesId: seriesIdOf(series),
    petId: String(series.petId),
    seq,
    title: String(series.title),
    category: series.category as OccurrenceView['category'],
    dueDate,
    state: occurrenceState({ state: 'pending', dueDate }, today),
    snoozed: false,
    projected: true,
    version: 0,
  };
  const dueTime = str(series.dueTime);
  if (dueTime !== undefined) view.dueTime = dueTime;
  const notes = str(series.notes);
  if (notes !== undefined) view.notes = notes;
  return view;
}

// ---------------------------------------------------------------------------
// Actions and record prefill
// ---------------------------------------------------------------------------

export interface ActionContext {
  /** Stored state of the occurrence (a projected one is `pending`). */
  state: 'pending' | 'done' | 'skipped' | 'cancelled';
  /** The current occurrence of an active series. */
  current: boolean;
  snoozed: boolean;
  /** Pet not active: read-only (CL-01). */
  readOnly: boolean;
  hasSourceRecord: boolean;
}

/** Actions that apply to the state (CL-16: the ones that do not apply are not shown). */
export function occurrenceActions(ctx: ActionContext): OccurrenceActionName[] {
  const actions: OccurrenceActionName[] = [];
  if (!ctx.readOnly) {
    if (ctx.state === 'pending') {
      if (ctx.current) actions.push('done', 'snooze');
      if (ctx.current && ctx.snoozed) actions.push('unsnooze');
      actions.push('skip', 'reschedule', 'edit');
      actions.push('cancel_series');
    }
    actions.push('delete_series');
  }
  if (ctx.hasSourceRecord) actions.push('open_record');
  return actions;
}

/** Offer to record a vaccination or an antiparasitic treatment after "done" (CL-06, OQ-5). */
export function recordPrefillFor(
  occurrence: PlainItem,
  completedOn: string,
  seriesId: string,
): RecordPrefill | null {
  const category = occurrence.category;
  if (category !== 'vaccination' && category !== 'antiparasitic') return null;
  return {
    petId: String(occurrence.petId),
    category,
    date: completedOn,
    title: String(occurrence.title),
    reminderSeriesId: seriesId,
  };
}
