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

export type StoredSeriesKind = 'reminder' | 'dose' | 'appointment' | 'trip' | 'trip_deadline';

/** The kind of a stored series (004 items have none: `reminder`). */
export const seriesKindOf = (series: PlainItem): StoredSeriesKind =>
  series.kind === 'dose' ||
  series.kind === 'appointment' ||
  series.kind === 'trip' ||
  series.kind === 'trip_deadline'
    ? series.kind
    : 'reminder';

/**
 * Record-managed series (dose, appointment): the 004 edit, split, cancel and delete routes refuse them (CL-09, CL-10).
 * Trip series (`trip`, `trip_deadline`) stay user-editable with the 004 routes (010 CL-20, CL-21, FR-172).
 */
export const isManagedSeries = (series: PlainItem): boolean =>
  series.managedBy === 'record' ||
  seriesKindOf(series) === 'dose' ||
  seriesKindOf(series) === 'appointment';

export function toSeriesView(item: PlainItem): ReminderSeriesView {
  const recurrence = storedRecurrence(item);
  const view: Contract<ReminderSeriesView> = {
    seriesId: seriesIdOf(item),
    petId: String(item.petId),
    kind: seriesKindOf(item),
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
  if (isManagedSeries(item)) view.managed = true;
  if (seriesKindOf(item) === 'dose') {
    view.doseSchedule = item.doseSchedule as ReminderSeriesView['doseSchedule'];
    const courseStart = str(item.courseStart);
    if (courseStart !== undefined) view.courseStart = courseStart;
    const courseEnd = str(item.courseEnd);
    if (courseEnd !== undefined) view.courseEnd = courseEnd;
    // Verbatim: never trimmed or normalised (FR-073, D19).
    if (typeof item.dosageText === 'string') view.dosageText = item.dosageText;
  }
  const source = str(item.sourceRecordId);
  if (source !== undefined) view.sourceRecordId = source;
  // 010 (FR-172): `trip` and `trip_deadline` series link back to their trip.
  const sourceTrip = str(item.sourceTripId);
  if (sourceTrip !== undefined) view.sourceTripId = sourceTrip;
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
  const completedAt = str(item.completedAt);
  if (completedAt !== undefined) view.completedAt = completedAt;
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

/** A projected dose (not stored): version 0, state from its date (a dose is never snoozed or overridden). */
export function toProjectedDoseView(
  series: PlainItem,
  seq: number,
  slot: { dueDate: string; dueTime: string },
  today: string,
): OccurrenceView {
  return {
    ...toProjectedView(series, seq, slot.dueDate, today),
    category: 'medication',
    dueTime: slot.dueTime,
  };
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
  /** Kind of the series (default `reminder`). */
  kind?: StoredSeriesKind;
  /** Dose: the dose can be marked now (`past` or `current` and dated today or earlier). */
  markable?: boolean;
  /** Appointment: the appointment day has come (`complete_appointment` is allowed from that day). */
  due?: boolean;
}

/** Actions that apply to the state (CL-16: the ones that do not apply are not shown). */
export function occurrenceActions(ctx: ActionContext): OccurrenceActionName[] {
  const actions: OccurrenceActionName[] = [];
  const kind = ctx.kind ?? 'reminder';
  if (kind === 'dose') {
    // Given / Skipped only on a dose that can be marked; the course is managed through its record (CL-09).
    if (!ctx.readOnly && ctx.markable === true && ctx.state === 'pending')
      actions.push('done', 'skip');
    actions.push('open_course');
    return actions;
  }
  if (kind === 'appointment') {
    if (!ctx.readOnly && ctx.state === 'pending') {
      if (ctx.current) actions.push('snooze');
      if (ctx.current && ctx.snoozed) actions.push('unsnooze');
      if (ctx.due === true) actions.push('complete_appointment');
      actions.push('cancel_appointment');
    }
    if (ctx.hasSourceRecord) actions.push('open_record');
    return actions;
  }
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

// ---------------------------------------------------------------------------
// Record summary of an occurrence detail (005)
// ---------------------------------------------------------------------------

/** `OccurrenceDetail.record` from the stored record item and the series snapshots (the dosage is verbatim). */
export function toRecordSummary(
  record: PlainItem,
  series: PlainItem,
): NonNullable<OccurrenceDetail['record']> {
  const recordId = String(record.SK).slice('REC#'.length);
  const summary: NonNullable<OccurrenceDetail['record']> = {
    recordId,
    category: typeof record.category === 'string' ? record.category : String(series.category),
    title: String(series.title),
  };
  if (seriesKindOf(series) === 'dose' && typeof series.dosageText === 'string') {
    summary.dosageText = series.dosageText;
  }
  if (typeof record.status === 'string') summary.status = record.status;
  return summary;
}
