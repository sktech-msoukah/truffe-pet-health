// Reminder series linked to a record (CL-05, CL-07, CL-10, CL-14; plan D3, D5) [FR-065] [FR-068] [FR-082].
// Booster (vaccination) and recurrence (antiparasitic) are USER-MANAGED `kind = 'reminder'` series created through the
// 004 internal API `createSeries` with `sourceRecordId`. Their ids are deterministic (`<key>#booster`,
// `<key>#recurrence`), so a retry with the same `Idempotency-Key` heals a missing series (two-step write, D5).
// Dose and appointment series are RECORD-MANAGED (created by T014, removed here with the record, CL-14).
// R-1 / A11: the series reads below use `getSeriesItem` (GetItem) and `deleteSeries` -> `findOwnedSeries` ->
// `ownerPetIds` (a Query on `index/GSI1`): the `api-records` CDK grant needs `dynamodb:Query` on `index/GSI1` (T025).
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { BoosterInput, RecurrenceInput } from '@truffe-pet-health/shared/api/records';
import { ID_SCOPES, keys } from '@truffe-pet-health/shared/model/keys';
import { occurrenceDate } from '@truffe-pet-health/shared/time/recurrence';
import { isConditionFailed } from '../pets/common.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { ConflictError } from '../platform/errors.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import {
  assertDueDateInWindow,
  cancelSeries,
  createSeries,
  deleteSeries,
  getOccurrenceItem,
  getSeriesItem,
  type CreateSeriesResult,
  type DeleteResult,
} from '../reminders/series.ts';
import { isManagedSeries, seriesIdOf } from '../reminders/view.ts';

/** Channels of a record reminder (CL-05, CL-07): in-app and email. */
const RECORD_REMINDER_CHANNELS = ['inapp', 'email'] as ('inapp' | 'email')[];

export type LinkedLead = BoosterInput['leadDays'];

/** Series id of the booster proposal of the record created with `idempotencyKey` (CL-05). */
export const boosterSeriesId = (sub: string, idempotencyKey: string): string =>
  idFromKey(sub, ID_SCOPES.reminder, `${idempotencyKey}#booster`);

/** Series id of the antiparasitic recurrence of the record created with `idempotencyKey` (CL-07). */
export const recurrenceSeriesId = (sub: string, idempotencyKey: string): string =>
  idFromKey(sub, ID_SCOPES.reminder, `${idempotencyKey}#recurrence`);

const RECURRENCE_UNIT_TO_SERIES = { days: 'days', weeks: 'weeks', months: 'months' } as const;

/** First due date of a recurrence: `date + every x unit` (Luxon month-end clamping, CL-07). */
export function recurrenceAnchor(date: string, recurrence: RecurrenceInput): string {
  const due = occurrenceDate(
    {
      anchorDate: date,
      anchorSeq: 1,
      recurrence: {
        type: 'every',
        every: recurrence.every,
        unit: RECURRENCE_UNIT_TO_SERIES[recurrence.unit],
        ends: { type: 'never' },
      },
    },
    2,
  );
  // `occurrenceDate` only returns null for a seq outside the rules; seq 2 of an endless recurrence always exists.
  if (due === null) throw new RangeError('recurrence has no second occurrence');
  return due;
}

/** Window check of the 004 create, made BEFORE the record is written so that a refusal leaves nothing behind. */
export function assertBoosterInWindow(booster: BoosterInput, today: string): void {
  assertDueDateInWindow(booster.dueDate, today, ['body', 'booster', 'dueDate']);
}

export function assertRecurrenceInWindow(
  date: string,
  recurrence: RecurrenceInput,
  today: string,
): void {
  assertDueDateInWindow(recurrenceAnchor(date, recurrence), today, ['body', 'recurrence', 'every']);
}

export interface CreateLinkedInput {
  sub: string;
  petId: string;
  recordId: string;
  /** The record's `Idempotency-Key` (never logged). */
  idempotencyKey: string;
  now: Date;
  correlationId?: string | undefined;
}

/** Booster reminder: category `vaccination`, no recurrence, `sourceRecordId = recordId` (CL-05). */
export function createBoosterSeries(
  input: CreateLinkedInput & { booster: BoosterInput },
): Promise<CreateSeriesResult> {
  return createSeries({
    sub: input.sub,
    idempotencyKey: `${input.idempotencyKey}#booster`,
    now: input.now,
    ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
    body: {
      petId: input.petId,
      title: input.booster.title,
      category: 'vaccination',
      dueDate: input.booster.dueDate,
      recurrence: { type: 'none' },
      repeatFrom: 'completion',
      leadDays: input.booster.leadDays,
      channels: [...RECORD_REMINDER_CHANNELS],
      sourceRecordId: input.recordId,
    },
  });
}

/** Recurrence reminder: category `antiparasitic`, endless, `repeatFrom = completion` (CL-07). */
export function createRecurrenceSeries(
  input: CreateLinkedInput & {
    date: string;
    recurrence: RecurrenceInput;
    reminder: { title: string; leadDays: LinkedLead };
  },
): Promise<CreateSeriesResult> {
  return createSeries({
    sub: input.sub,
    idempotencyKey: `${input.idempotencyKey}#recurrence`,
    now: input.now,
    ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
    body: {
      petId: input.petId,
      title: input.reminder.title,
      category: 'antiparasitic',
      dueDate: recurrenceAnchor(input.date, input.recurrence),
      recurrence: {
        type: 'every',
        every: input.recurrence.every,
        unit: ({ days: 'day', weeks: 'week', months: 'month' } as const)[input.recurrence.unit],
        ends: { type: 'never' },
      },
      repeatFrom: 'completion',
      leadDays: input.reminder.leadDays,
      channels: [...RECORD_REMINDER_CHANNELS],
      sourceRecordId: input.recordId,
    },
  });
}

// ---------------------------------------------------------------------------
// Reading the links
// ---------------------------------------------------------------------------

export interface LinkedReminderRow {
  seriesId: string;
  kind: 'reminder' | 'dose' | 'appointment';
  state: 'active' | 'ended' | 'cancelled';
  /** True for dose and appointment series (deleted with the record). */
  managed: boolean;
  nextDueDate?: string;
}

const KINDS = new Set(['reminder', 'dose', 'appointment']);
const STATES = new Set(['active', 'ended', 'cancelled']);

/** The series ids a record points to (booster, recurrence, appointment: `reminderSeriesId`; course: `doseSeriesId`). */
export function linkedSeriesIds(item: PlainItem): string[] {
  const ids: string[] = [];
  for (const key of ['reminderSeriesId', 'doseSeriesId'] as const) {
    const id = item[key];
    if (typeof id === 'string' && id !== '') ids.push(id);
  }
  return ids;
}

export function toLinkedRow(series: PlainItem): LinkedReminderRow | undefined {
  const kind = typeof series.kind === 'string' && KINDS.has(series.kind) ? series.kind : 'reminder';
  const state = typeof series.state === 'string' ? series.state : undefined;
  if (state === undefined || !STATES.has(state)) return undefined;
  return {
    seriesId: seriesIdOf(series),
    kind: kind as LinkedReminderRow['kind'],
    state: state as LinkedReminderRow['state'],
    managed: isManagedSeries(series),
  };
}

/** Reads each linked series (GetItem); a missing series is read as "no reminder" (CL-05). */
export async function readLinkedSeries(petId: string, item: PlainItem): Promise<PlainItem[]> {
  const found: PlainItem[] = [];
  for (const id of linkedSeriesIds(item)) {
    const series = await getSeriesItem(petId, id);
    if (series !== undefined && series.ownerId === item.ownerId) found.push(series);
  }
  return found;
}

/** `linkedReminders` of the record view: state, kind and the next due date of the active ones (<= 3 rows). */
export async function describeLinkedReminders(
  petId: string,
  item: PlainItem,
): Promise<LinkedReminderRow[]> {
  const rows: LinkedReminderRow[] = [];
  for (const series of await readLinkedSeries(petId, item)) {
    const row = toLinkedRow(series);
    if (row === undefined) continue;
    if (row.state === 'active' && typeof series.currentSeq === 'number') {
      const occ = await getOccurrenceItem({
        petId,
        seriesId: row.seriesId,
        seq: series.currentSeq,
      });
      if (typeof occ?.dueDate === 'string') row.nextDueDate = occ.dueDate;
    }
    rows.push(row);
  }
  return rows.slice(0, 3);
}

/** The `linkedReminders` row of a series just created by `createSeries` (create response, no re-read). */
export function linkedRowOfCreated(result: CreateSeriesResult): LinkedReminderRow {
  const row: LinkedReminderRow = {
    seriesId: result.seriesId,
    kind: 'reminder',
    state: 'active',
    managed: false,
  };
  const due = result.current?.dueDate;
  if (typeof due === 'string') row.nextDueDate = due;
  return row;
}

// ---------------------------------------------------------------------------
// Removing the links with the record (CL-14)
// ---------------------------------------------------------------------------

/** `REMOVE sourceRecordId` on a user-managed series kept after its record is deleted (`reminders=keep`, OQ-11). */
export async function detachSeriesFromRecord(
  sub: string,
  petId: string,
  seriesId: string,
): Promise<void> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.reminderSeries(petId, seriesId),
        UpdateExpression: 'REMOVE #sourceRecordId',
        ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub',
        ExpressionAttributeNames: { '#sourceRecordId': 'sourceRecordId', '#ownerId': 'ownerId' },
        ExpressionAttributeValues: { ':sub': sub },
      }),
    );
  } catch (err) {
    // The series was deleted by the owner in the meantime: nothing to detach.
    if (!isConditionFailed(err)) throw err;
  }
}

/**
 * `reminders=cancel`: 004 cancel (history kept, entries deleted). A series that moved since it was read (snooze,
 * done) is re-read and cancelled once more; a cancelled series is already done (safe to re-run).
 */
export async function cancelUserSeries(input: {
  sub: string;
  petId: string;
  seriesId: string;
  now: Date;
  correlationId?: string | undefined;
}): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const series = await getSeriesItem(input.petId, input.seriesId);
    if (series === undefined || series.state === 'cancelled') return;
    try {
      await cancelSeries({
        sub: input.sub,
        seriesId: input.seriesId,
        expectedVersion: Number(series.version),
        now: input.now,
        ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      });
      return;
    } catch (err) {
      if (!(err instanceof ConflictError) || attempt === 1) throw err;
    }
  }
}

/**
 * Deletes a record-managed series (dose or appointment) with its occurrences and entries (004 CL-11 delete, bounded
 * loop: `deleting` means "retry the same request"). `internal: true` bypasses the `managed_by_record` guard of the
 * 004 routes and needs no version (a dose chain step bumps it).
 */
export function removeManagedSeries(input: {
  sub: string;
  petId: string;
  seriesId: string;
  correlationId?: string | undefined;
}): Promise<DeleteResult> {
  return deleteSeries({
    sub: input.sub,
    seriesId: input.seriesId,
    internal: true,
    ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
  });
}
