// Visits and appointments (005-A, 005-E, 005-F, 005-G; CL-10) [US-028] [FR-075] [FR-076] [FR-077] [FR-213] [NFR-034].
// A PLANNED visit is a `REC` item (`status = 'planned'`, `time` required) plus ONE appointment series
// (`kind = 'appointment'`, `managedBy = 'record'`, no follow-ups, `sourceRecordId = recordId`) created through the 004
// internal API. Reschedule, complete and cancel put the record's update and the series' items (T012 builders) in the
// SAME `TransactWriteItems` (record FIRST, so reasons[0] is the record), then settle the notification entries.
//
// Exports for the router (T018):
//   planAppointment / updatePlannedVisit   `RecordCreateExtensions.planAppointment` / `RecordUpdateExtensions.updatePlannedVisit`
//   completeAppointment                     POST .../complete (If-Match, body CompleteAppointmentInput) -> RecordView
//   cancelAppointment                       POST .../cancel   (If-Match)                                 -> RecordView
// Logs: ids and outcome codes only, never reasons, vet names or clinics (CL-21).
import type {
  CompleteAppointmentInput,
  RecordCreate,
  RecordPatch,
  RecordView,
} from '@truffe-pet-health/shared/api/records';
import type { ReminderCreate } from '@truffe-pet-health/shared/api/reminders';
import { ID_SCOPES, keys, lsi1, lsi2 } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { addLocalYears } from '@truffe-pet-health/shared/reminders/limits';
import { RECORD_LIMITS } from '@truffe-pet-health/shared/records/limits';
import { localToUtc } from '@truffe-pet-health/shared/time/index';
import { transact } from '../pets/common.ts';
import { mainTableName } from '../platform/ddb.ts';
import { cancellationReasons, type PlainItem } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { ResourceReadOnlyError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed, type ValidationIssue } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import {
  appointmentCloseItems,
  appointmentRescheduleItems,
  loadAppointment,
  settleAppointmentEntries,
} from '../reminders/occurrences.ts';
import { assertDueDateInWindow, createSeries } from '../reminders/series.ts';
import { commitRecord, fieldContextOf, type CreateContext, type CreateOutcome } from './create.ts';
import {
  collectIssues,
  createAttributes,
  mergeChanges,
  patchChanges,
  searchTextChange,
  type Changes,
  type FieldContext,
} from './fields.ts';
import type { LinkedReminderRow } from './linked-series.ts';
import {
  RecordVersionConflict,
  applyRecordUpdate,
  buildRecordItem,
  getOwnedRecordItem,
  readRecordOwnerContext,
  recordFailureOf,
  recordUpdateTransactItem,
  updateRecordItem,
  type RecordItem,
} from './repository.ts';
import { recordConflict, type UpdateContext } from './update.ts';
import { assertVetContact } from './vet-contact.ts';
import { loadRecordView, renderTextRef } from './view.ts';

type VisitCreate = Extract<RecordCreate, { category: 'visit' }>;
type VisitPatch = Extract<RecordPatch, { category: 'visit' }>;
type TransactItems = NonNullable<Parameters<typeof transact>[0]>;

/** Default reminder of a planned appointment: 1 day before (CL-10). */
const DEFAULT_LEAD_DAYS: ReminderCreate['leadDays'] = [1];
const TITLE_MAX = 120;

const issue = (field: string, code: string): ValidationIssue => ({ path: ['body', field], code });
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Series id of the appointment of the record created with `idempotencyKey` (CL-10). */
export const appointmentSeriesId = (sub: string, idempotencyKey: string): string =>
  idFromKey(sub, ID_SCOPES.reminder, `${idempotencyKey}#appointment`);

/** Title snapshot of the series: the reason, else the visit-type label (account language), at most 120 characters. */
export function appointmentTitle(
  item: PlainItem,
  language: Parameters<typeof renderTextRef>[1],
): string {
  // One line (004 rule): every whitespace run, line breaks included, becomes a single space.
  const reason = str(item.reason)?.replace(/\s+/gu, ' ').trim();
  const text =
    reason !== undefined && reason !== ''
      ? reason
      : renderTextRef(
          { key: 'records.title.visit.type', params: { visitType: String(item.visitType) } },
          language,
        );
  return [...text].slice(0, TITLE_MAX).join('').trim();
}

/** Issues of a planned visit on the MERGED record: date window, `time` required, date-time after now. */
function plannedIssues(
  merged: PlainItem,
  field: FieldContext,
  now: Date,
  checkFuture: boolean,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const date = String(merged.date);
  if (
    date < RECORD_LIMITS.minDate ||
    date > addLocalYears(field.today, RECORD_LIMITS.maxYearsAhead)
  ) {
    issues.push(issue('date', 'out_of_range'));
    return issues;
  }
  const time = str(merged.time);
  if (time === undefined) {
    issues.push(issue('time', 'required'));
    return issues;
  }
  if (checkFuture && localToUtc(date, time, field.timeZone).getTime() <= now.getTime()) {
    issues.push(issue(date < field.today ? 'date' : 'time', 'date_in_past'));
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Plan (005-A with the appointment series)
// ---------------------------------------------------------------------------

/**
 * Plans an appointment (`RecordCreateExtensions.planAppointment`): validation, the record (`status = planned`, step 1)
 * and the appointment series with its single occurrence and entries (step 2, replay-safe through deterministic ids).
 * A date-time that is not after now is `date_in_past` (the UI offers "Record a past visit").
 */
export async function planAppointment(
  ctx: CreateContext,
  body: VisitCreate,
): Promise<CreateOutcome> {
  const field = fieldContextOf(ctx);
  const attributes = createAttributes('visit', body, field);
  attributes.status = 'planned';
  const issues = plannedIssues({ ...attributes, date: body.date }, field, ctx.now, true);
  if (issues.length > 0) throw validationFailed(issues);
  await assertVetContact(ctx.sub, attributes.vetContactId);
  // The 004 create checks its due-date window: refuse BEFORE the record is written, so nothing is left behind.
  assertDueDateInWindow(body.date, ctx.today, ['body', 'date']);

  const reminderSeriesId = appointmentSeriesId(ctx.sub, ctx.idempotencyKey);
  const written = await commitRecord(
    ctx,
    buildRecordItem({
      sub: ctx.sub,
      petId: ctx.petId,
      recordId: ctx.recordId,
      category: 'visit',
      date: body.date,
      attributes,
      reminderSeriesId,
      now: ctx.now.toISOString(),
    }),
  );
  const item = written.item;
  // A replay of a record that is no longer planned (completed, cancelled) must not re-create a series.
  if (item.status !== 'planned') return { item, replay: written.replay };

  const created = await createSeries({
    sub: ctx.sub,
    idempotencyKey: `${ctx.idempotencyKey}#appointment`,
    kind: 'appointment',
    now: ctx.now,
    ...(ctx.correlationId === undefined ? {} : { correlationId: ctx.correlationId }),
    body: {
      petId: ctx.petId,
      title: appointmentTitle(item, ctx.owner.language),
      category: 'appointment',
      dueDate: String(item.date),
      dueTime: String(item.time),
      recurrence: { type: 'none' },
      repeatFrom: 'due',
      leadDays: body.reminder?.leadDays ?? DEFAULT_LEAD_DAYS,
      channels: ['inapp', 'email'],
      sourceRecordId: ctx.recordId,
    },
  });
  const linked: LinkedReminderRow = {
    seriesId: created.seriesId,
    kind: 'appointment',
    state: 'active',
    managed: true,
    nextDueDate: String(item.date),
  };
  return { item, replay: written.replay, ...(written.replay ? {} : { linked: [linked] }) };
}

// ---------------------------------------------------------------------------
// Record + appointment series in one transaction
// ---------------------------------------------------------------------------

const failed = (code: string | undefined): boolean => code === 'ConditionalCheckFailed';

/**
 * Runs the record's update FIRST and the appointment series' items after it in one transaction. An appointment that
 * is gone or no longer pending/active is skipped (the record alone changes, the link is stale). A cancellation caused
 * only by the series or its occurrence (a snooze, a concurrent close) re-reads and retries once (A5), then answers 409
 * with the current record. Entries are settled after the commit.
 */
async function writeWithAppointment(input: {
  sub: string;
  petId: string;
  recordId: string;
  seriesId: string | undefined;
  recordItem: TransactItems[number];
  seriesItems: (loaded: { series: PlainItem; occurrence: PlainItem }) => TransactItems;
  /** The occurrence after the change, or null when the appointment is closed. */
  occurrenceAfter: (occurrence: PlainItem) => PlainItem | null;
  now: Date;
}): Promise<void> {
  const { sub, petId, recordId } = input;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const loaded =
      input.seriesId === undefined ? undefined : await loadAppointment(sub, petId, input.seriesId);
    const usable = loaded?.series.state === 'active' && loaded.occurrence.state === 'pending';
    const items: TransactItems = usable
      ? [input.recordItem, ...input.seriesItems(loaded)]
      : [input.recordItem];
    try {
      await transact(items);
    } catch (err) {
      const reasons = cancellationReasons(err);
      if (failed(reasons[0]?.code)) recordFailureOf({ item: reasons[0]?.item }, sub);
      if (!usable || !reasons.slice(1).some((r) => failed(r.code))) throw err;
      if (attempt === 1) {
        throw new RecordVersionConflict(await getOwnedRecordItem(sub, petId, recordId));
      }
      continue;
    }
    if (usable) {
      await settleAppointmentEntries({
        sub,
        series: loaded.series,
        occurrence: input.occurrenceAfter(loaded.occurrence),
        now: input.now,
      });
    }
    return;
  }
}

// ---------------------------------------------------------------------------
// Reschedule and edit (005-G)
// ---------------------------------------------------------------------------

/**
 * Edit of a PLANNED visit (`RecordUpdateExtensions.updatePlannedVisit`): the visit fields; a change of `date` or
 * `time` (a date-time after now, else `date_in_past`) reschedules the appointment's current occurrence (internal 004
 * reschedule, entries re-planned) in the same transaction. Other edits change the record only.
 */
export async function updatePlannedVisit(
  ctx: UpdateContext,
  body: VisitPatch,
): Promise<{ item: RecordItem }> {
  const { sub, petId, recordId, stored } = ctx;
  const nowIso = ctx.now.toISOString();
  const field: FieldContext = {
    species: ctx.pet.species as FieldContext['species'],
    today: ctx.today,
    timeZone: ctx.owner.timeZone,
  };
  const changes: Changes = patchChanges('visit', stored, body, field);
  const date = typeof body.date === 'string' ? body.date : undefined;
  if (date !== undefined) changes.set.date = date;
  const merged = mergeChanges(stored, changes);

  const moved = merged.date !== stored.date || merged.time !== stored.time;
  const issues = plannedIssues(merged, field, ctx.now, moved);
  if (issues.length > 0) throw validationFailed(issues);
  await assertVetContact(sub, changes.set.vetContactId);

  if (date !== undefined && date !== stored.date) {
    Object.assign(changes.set, {
      ...lsi1.recordByDate(date, recordId),
      ...lsi2.recordByCategory('visit', date, recordId),
    });
  }
  const search = searchTextChange(stored, merged);
  if (search.set !== undefined) changes.set.searchText = search.set;
  if (search.remove === true) changes.remove.push('searchText');

  const update = {
    sub,
    petId,
    recordId,
    expectedVersion: ctx.expectedVersion,
    set: changes.set,
    remove: changes.remove,
    now: nowIso,
  };
  const seriesId = str(stored.reminderSeriesId);
  const retitle =
    'reason' in changes.set || changes.remove.includes('reason') || 'visitType' in changes.set;
  if (seriesId === undefined || (!moved && !retitle)) {
    return { item: await updateRecordItem(update) };
  }
  const dueDate = String(merged.date);
  const dueTime = String(merged.time);
  // R-15: the title snapshot follows the reason (else the visit type), on the series AND its pending occurrence, in
  // the same transaction as the record.
  const title = retitle ? appointmentTitle(merged, ctx.owner.language) : undefined;
  await writeWithAppointment({
    sub,
    petId,
    recordId,
    seriesId,
    recordItem: recordUpdateTransactItem(update),
    seriesItems: (loaded) => {
      const base = moved
        ? appointmentRescheduleItems({
            sub,
            recordId,
            series: loaded.series,
            occurrence: loaded.occurrence,
            dueDate,
            dueTime,
            now: ctx.now,
          })
        : [];
      if (title === undefined) return base;
      return moved
        ? withTitle(base, title)
        : titleItems({
            sub,
            recordId,
            series: loaded.series,
            occurrence: loaded.occurrence,
            title,
            now: ctx.now,
          });
    },
    occurrenceAfter: (occurrence) => ({
      ...occurrence,
      ...(moved ? { dueDate, dueTime } : {}),
      ...(title === undefined ? {} : { title }),
    }),
    now: ctx.now,
  });
  return { item: applyRecordUpdate(stored, changes.set, changes.remove, nowIso) };
}

/** Adds `title` to the SET clause of the series and occurrence updates of a reschedule (one write per item). */
function withTitle(items: TransactItems, title: string): TransactItems {
  return items.map((item) => {
    const u = item.Update;
    if (u === undefined) return item;
    return {
      Update: {
        ...u,
        UpdateExpression: String(u.UpdateExpression).replace(/^SET /u, 'SET #title = :title, '),
        ExpressionAttributeNames: { ...u.ExpressionAttributeNames, '#title': 'title' },
        ExpressionAttributeValues: { ...u.ExpressionAttributeValues, ':title': title },
      },
    };
  });
}

/** The series' and the pending occurrence's title updates when only the title changes (R-15). */
function titleItems(input: {
  sub: string;
  recordId: string;
  series: PlainItem;
  occurrence: PlainItem;
  title: string;
  now: Date;
}): TransactItems {
  const { series, occurrence } = input;
  const petId = String(series.petId);
  const seriesId = String(series.SK).replace(/^RSER#/u, '');
  const now = input.now.toISOString();
  return [
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.reminderSeries(petId, seriesId),
        UpdateExpression: 'SET #title = :title, #updatedAt = :now, #version = #version + :one',
        ConditionExpression: '#sourceRecordId = :rid AND #ownerId = :sub AND #state = :active',
        ExpressionAttributeNames: {
          '#title': 'title',
          '#updatedAt': 'updatedAt',
          '#version': 'version',
          '#sourceRecordId': 'sourceRecordId',
          '#ownerId': 'ownerId',
          '#state': 'state',
        },
        ExpressionAttributeValues: {
          ':title': input.title,
          ':now': now,
          ':one': 1,
          ':rid': input.recordId,
          ':sub': input.sub,
          ':active': 'active',
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.reminderOccurrence({ petId, seriesId, seq: Number(occurrence.seq) }),
        UpdateExpression: 'SET #title = :title, #updatedAt = :now, #version = #version + :one',
        ConditionExpression: '#state = :pending',
        ExpressionAttributeNames: {
          '#title': 'title',
          '#updatedAt': 'updatedAt',
          '#version': 'version',
          '#state': 'state',
        },
        ExpressionAttributeValues: {
          ':title': input.title,
          ':now': now,
          ':one': 1,
          ':pending': 'pending',
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// Complete and cancel (005-E, 005-F)
// ---------------------------------------------------------------------------

export interface AppointmentActionInput {
  sub: string;
  petId: string;
  recordId: string;
  /** Version of the `If-Match` header. */
  expectedVersion: number;
  now?: Date;
  correlationId?: string;
}

/** The planned visit an action applies to: 404 / 409 `not_an_appointment`, version conflict, `appointment_not_planned`. */
async function loadPlannedVisit(input: AppointmentActionInput) {
  const { sub, petId, recordId } = input;
  const now = input.now ?? new Date();
  const pet = await loadOwnedPet(sub, petId, { requireActive: true });
  const owner = await readRecordOwnerContext(sub);
  const today = todayInZone(owner.timeZone, now);
  const stored = await getOwnedRecordItem(sub, petId, recordId);
  if (stored.category !== 'visit') {
    throw new ResourceReadOnlyError({ details: { reason: 'not_an_appointment' } });
  }
  if (Number(stored.version) !== input.expectedVersion) throw await recordConflict(stored, today);
  if (stored.status !== 'planned') {
    throw new ResourceReadOnlyError({ details: { reason: 'appointment_not_planned' } });
  }
  return { now, pet, owner, today, stored };
}

/**
 * `POST .../complete` (FR-077): the planned visit becomes `completed` with the confirmed fields (`date` <= today, the
 * UI prefills them from the appointment), the occurrence closes `done` and the series ends, in one transaction.
 * Allowed from the appointment day (`appointment_not_due` before).
 */
export async function completeAppointment(
  input: AppointmentActionInput & { body: CompleteAppointmentInput },
): Promise<RecordView> {
  const { recordId, body } = input;
  const { now, pet, owner, today, stored } = await loadPlannedVisit(input);
  if (String(stored.date) > today) {
    throw new ResourceReadOnlyError({ details: { reason: 'appointment_not_due' } });
  }
  const field: FieldContext = {
    species: pet.species as FieldContext['species'],
    today,
    timeZone: owner.timeZone,
  };

  const set: Record<string, unknown> = {
    status: 'completed',
    completedFromAppointment: true,
    visitType: body.visitType,
    date: body.date,
  };
  const remove: string[] = [];
  for (const name of ['time', 'reason', 'vetName', 'clinic', 'notes'] as const) {
    const value = str(body[name]);
    if (value !== undefined) set[name] = value;
    else if (stored[name] !== undefined) remove.push(name);
  }
  if (typeof set.time === 'string') {
    set.zone =
      set.time === stored.time && str(stored.zone) !== undefined ? stored.zone : owner.timeZone;
  } else if (stored.zone !== undefined) remove.push('zone');

  const merged = mergeChanges(stored, { set, remove });
  const issues = collectIssues(merged, field);
  if (issues.length > 0) throw validationFailed(issues);
  if (body.date !== stored.date) {
    Object.assign(set, {
      ...lsi1.recordByDate(body.date, recordId),
      ...lsi2.recordByCategory('visit', body.date, recordId),
    });
  }
  const search = searchTextChange(stored, merged);
  if (search.set !== undefined) set.searchText = search.set;
  if (search.remove === true) remove.push('searchText');

  return closePlannedVisit({ input, now, today, stored, set, remove, outcome: 'done' });
}

/**
 * `POST .../cancel` (FR-077, "No" to "Did this appointment take place?"): `status = cancelled`, the occurrence
 * `cancelled`, the series `cancelled` and its entries deleted. The record stays in the timeline as "cancelled".
 */
export async function cancelAppointment(input: AppointmentActionInput): Promise<RecordView> {
  const { now, today, stored } = await loadPlannedVisit(input);
  return closePlannedVisit({
    input,
    now,
    today,
    stored,
    set: { status: 'cancelled' },
    remove: [],
    outcome: 'cancelled',
  });
}

async function closePlannedVisit(args: {
  input: AppointmentActionInput;
  now: Date;
  today: string;
  stored: RecordItem;
  set: Record<string, unknown>;
  remove: string[];
  outcome: 'done' | 'cancelled';
}): Promise<RecordView> {
  const { input, now, today, stored, set, remove, outcome } = args;
  const { sub, petId, recordId } = input;
  const nowIso = now.toISOString();
  const update = {
    sub,
    petId,
    recordId,
    expectedVersion: input.expectedVersion,
    set,
    remove,
    now: nowIso,
    requireStatus: 'planned',
  };
  try {
    await writeWithAppointment({
      sub,
      petId,
      recordId,
      seriesId: str(stored.reminderSeriesId),
      recordItem: recordUpdateTransactItem(update),
      seriesItems: (loaded) =>
        appointmentCloseItems({
          sub,
          recordId,
          series: loaded.series,
          occurrence: loaded.occurrence,
          outcome,
          ...(outcome === 'done' ? { completedOn: today } : {}),
          now,
        }),
      occurrenceAfter: () => null,
      now,
    });
  } catch (err) {
    if (err instanceof RecordVersionConflict) throw await recordConflict(err.current, today);
    throw err;
  }
  logger.info('health record written', {
    event: 'RecordWritten',
    correlationId: input.correlationId,
    petId,
    category: 'visit',
    op: outcome === 'done' ? 'complete' : 'cancel',
    outcome: outcome === 'done' ? 'completed' : 'cancelled',
  });
  return loadRecordView(applyRecordUpdate(stored, set, remove, nowIso), { today });
}
