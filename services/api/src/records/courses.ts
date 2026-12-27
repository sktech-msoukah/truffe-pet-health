// Medication courses (005-D, 005-K, AP-15; CL-08, CL-09; T002 A2, A5, A6, A12) [US-027] [FR-070] [FR-071] [FR-073]
// [FR-074] [FR-213] [NFR-034].
// A course is one `REC` item (category `medication`, `date = start`) plus ONE dose series (`kind = 'dose'`, managed by
// the record) of the 005 dose engine (`reminders/doses.ts`). The series id is deterministic from the RECORD id
// (`idFromKey(sub, 'dose', recordId)`), so a missing series can be re-created ("repair") without the original
// `Idempotency-Key`. Writes: the record first (create) or the record and the series in one transaction (edit, stop).
//
// Exports for the router (T018):
//   createCourse / updateCourse        `RecordCreateExtensions.createCourse` and `RecordUpdateExtensions.updateCourse`
//   stopCourse                         POST .../stop     (If-Match, body StopCourseInput)  -> RecordView
//   listCourseDoses                    GET  .../doses    (from, to)                        -> DoseList
//   repairCourse                       re-creates a missing dose series                     -> RecordView
//   courseStatusFor                    `course` of a record view (`loadRecordView(item, { today, course })`)
// Logs: ids and outcome codes only, never medication names or dosage (CL-21).
import { isDeepStrictEqual } from 'node:util';
import type {
  CourseStatus,
  DoseList,
  RecordCreate,
  RecordPatch,
  RecordView,
  StopCourseInput,
} from '@truffe-pet-health/shared/api/records';
import { encodeOccurrenceRef, ID_SCOPES, lsi1, lsi2 } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { addLocalYears } from '@truffe-pet-health/shared/reminders/limits';
import { RECORD_LIMITS } from '@truffe-pet-health/shared/records/limits';
import {
  courseLastDay,
  daysBetween,
  expandDoses,
  type CourseEnd,
  type DoseSchedule,
} from '@truffe-pet-health/shared/time/index';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed, type ValidationIssue } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import {
  createDoseSeries,
  doseDisplayState,
  doseSlotOf,
  endDoseSeries,
  listDoses,
  listStoredDoses,
  replaceDoseSeries,
  reseedDoseChain,
  updateDoseSeries,
  type CourseTxResult,
  type CreateDoseSeriesResult,
  type DoseSeriesPatch,
  type TransactItems,
} from '../reminders/doses.ts';
import { getSeriesItem } from '../reminders/series.ts';
import type { CreateContext, CreateOutcome } from './create.ts';
import { commitRecord } from './create.ts';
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
import { searchTextChange, mergeChanges } from './fields.ts';
import { recordConflict, type UpdateContext } from './update.ts';
import { assertVetContact } from './vet-contact.ts';
import { loadRecordView } from './view.ts';
import type { LinkedReminderRow } from './linked-series.ts';

type MedicationCreate = Extract<RecordCreate, { category: 'medication' }>;
type MedicationPatch = Extract<RecordPatch, { category: 'medication' }>;

const issue = (field: (string | number)[], code: string): ValidationIssue => ({
  path: ['body', ...field],
  code,
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Series id of the course `recordId` (deterministic: repair needs no `Idempotency-Key`). */
export const courseSeriesId = (sub: string, recordId: string): string =>
  idFromKey(sub, ID_SCOPES.dose, recordId);

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Channels of a course (CL-09): in-app always, email with `doseEmails`. */
const channelsOf = (doseEmails: unknown): string[] =>
  doseEmails === true ? ['inapp', 'email'] : ['inapp'];

/** Last local day the series runs to: the stop date, else the course's last day, else null (ongoing). */
const seriesEndOf = (item: PlainItem): string | null =>
  str(item.stoppedOn) ?? str(item.lastDay) ?? null;

/** Dosage text: only control characters other than line breaks are refused (CL-08). Not trimmed. */
// eslint-disable-next-line no-control-regex
const BAD_DOSAGE_CHARS = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/;

/** Checks of a course window and end on the MERGED start and end (A2: also for an `end`-only patch). */
function courseIssues(input: {
  start: string;
  end: CourseEnd;
  today: string;
  startChanged: boolean;
  endChecked: boolean;
}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (
    input.startChanged &&
    (input.start < addLocalYears(input.today, -RECORD_LIMITS.courseStartYearsBack) ||
      input.start > addLocalYears(input.today, RECORD_LIMITS.courseStartYearsAhead))
  ) {
    issues.push(issue(['start'], 'out_of_range'));
  }
  if (input.endChecked && input.end.type === 'until') {
    if (input.end.date < input.start) issues.push(issue(['end', 'date'], 'end_before_start'));
    else if (daysBetween(input.start, input.end.date) >= RECORD_LIMITS.courseDaysMax) {
      issues.push(issue(['end', 'date'], 'out_of_range'));
    }
  }
  return issues;
}

/** `CourseStatus` from the stored record and its series (no read). */
export function buildCourseStatus(
  item: PlainItem,
  series: PlainItem | undefined,
  today: string,
  hasRecordedDoses?: boolean,
): CourseStatus {
  const stoppedOn = str(item.stoppedOn);
  const lastDay = str(item.lastDay);
  const seriesId = str(item.doseSeriesId);
  const state: CourseStatus['state'] =
    stoppedOn !== undefined
      ? 'stopped'
      : series?.state === 'ended' || (lastDay !== undefined && lastDay < today)
        ? 'ended'
        : 'active';
  const out: CourseStatus = { state };
  if (stoppedOn !== undefined) out.stoppedOn = stoppedOn;
  if (str(item.stopReason) !== undefined) out.stopReason = String(item.stopReason);
  if (lastDay !== undefined) out.lastDay = lastDay;
  if (seriesId !== undefined) out.doseSeriesId = seriesId;
  if (
    state === 'active' &&
    seriesId !== undefined &&
    series?.state === 'active' &&
    typeof series.currentSeq === 'number'
  ) {
    const slot = doseSlotOf(series, series.currentSeq);
    if (slot !== null) {
      out.nextDose = {
        occurrenceId: encodeOccurrenceRef({
          petId: String(item.petId),
          seriesId,
          seq: series.currentSeq,
        }),
        dueDate: slot.dueDate,
        dueTime: slot.dueTime,
      };
    }
  }
  if (hasRecordedDoses !== undefined) out.hasRecordedDoses = hasRecordedDoses;
  return out;
}

const isRecorded = (o: PlainItem): boolean => o.state === 'done' || o.state === 'skipped';

/**
 * Full course status of a stored record: the series (consistent read) for the state and the next dose, and the stored
 * doses for `hasRecordedDoses`. Pass it to `loadRecordView(item, { today, course })`. A missing series reads as "no next
 * dose" (the record's own dates still give `active` / `ended`).
 */
export async function courseStatusFor(item: PlainItem, today: string): Promise<CourseStatus> {
  const petId = String(item.petId);
  const seriesId = str(item.doseSeriesId);
  if (seriesId === undefined) return buildCourseStatus(item, undefined, today);
  const [series, doses] = await Promise.all([
    getSeriesItem(petId, seriesId),
    listStoredDoses(petId, seriesId),
  ]);
  return buildCourseStatus(item, series, today, doses.some(isRecorded));
}

function linkedRowOf(
  seriesId: string,
  series: PlainItem,
  current: PlainItem | null,
): LinkedReminderRow {
  const row: LinkedReminderRow = {
    seriesId,
    kind: 'dose',
    state:
      series.state === 'active' ? 'active' : series.state === 'cancelled' ? 'cancelled' : 'ended',
    managed: true,
  };
  if (typeof current?.dueDate === 'string') row.nextDueDate = current.dueDate;
  return row;
}

/** Creates (or, on a replay, heals) the dose series of a stored course record. Idempotent. */
async function ensureSeries(input: {
  sub: string;
  petId: string;
  item: PlainItem;
  now: Date;
  correlationId?: string | undefined;
}): Promise<CreateDoseSeriesResult> {
  const { item } = input;
  const recordId = String(item.recordId);
  return createDoseSeries({
    sub: input.sub,
    petId: input.petId,
    recordId,
    key: recordId,
    title: String(item.medication),
    dosageText: String(item.dosageText),
    schedule: item.schedule as DoseSchedule,
    start: String(item.start),
    courseEnd: seriesEndOf(item),
    channels: channelsOf(item.doseEmails),
    now: input.now,
    ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
  });
}

// ---------------------------------------------------------------------------
// Create (005-A + 005-K)
// ---------------------------------------------------------------------------

/**
 * Course creation (`RecordCreateExtensions.createCourse`): validation, then the record (step 1, `date = start`, A2) and
 * the dose series with its current dose (step 2). A replay of the same key re-runs step 2 and heals a missing series.
 */
export async function createCourse(
  ctx: CreateContext,
  body: MedicationCreate,
): Promise<CreateOutcome> {
  const issues = courseIssues({
    start: body.start,
    end: body.end,
    today: ctx.today,
    startChanged: true,
    endChecked: false,
  });
  if (BAD_DOSAGE_CHARS.test(body.dosageText)) {
    issues.push(issue(['dosageText'], 'invalid_characters'));
  }
  if (issues.length > 0) throw validationFailed(issues);
  await assertVetContact(ctx.sub, body.vetContactId);

  const lastDay = courseLastDay(body.start, body.end);
  const attributes: Record<string, unknown> = {
    medication: body.medication,
    dosageText: body.dosageText,
    schedule: body.schedule,
    start: body.start,
    end: body.end,
    doseEmails: body.doseEmails === true,
  };
  if (lastDay !== null) attributes.lastDay = lastDay;
  if (str(body.route) !== undefined) attributes.route = body.route;
  if (str(body.prescriber) !== undefined) attributes.prescriber = body.prescriber;
  if (str(body.vetContactId) !== undefined) attributes.vetContactId = body.vetContactId;
  if (str(body.notes) !== undefined) attributes.notes = body.notes;

  const written = await commitRecord(
    ctx,
    buildRecordItem({
      sub: ctx.sub,
      petId: ctx.petId,
      recordId: ctx.recordId,
      category: 'medication',
      date: body.start,
      attributes,
      doseSeriesId: courseSeriesId(ctx.sub, ctx.recordId),
      now: ctx.now.toISOString(),
    }),
  );

  // 007 (CL-28): an import saves the course without its dose series; the owner accepts it as a reminder proposal.
  if (ctx.deferDoseSeries === true) {
    return {
      item: written.item,
      replay: written.replay,
      course: buildCourseStatus(
        written.item,
        undefined,
        ctx.today,
        written.replay ? undefined : false,
      ),
    };
  }

  // Step 2 (idempotent: the stored record's values feed the series, also on a replay).
  const created = await ensureSeries({
    sub: ctx.sub,
    petId: ctx.petId,
    item: written.item,
    now: ctx.now,
    correlationId: ctx.correlationId,
  });
  return {
    item: written.item,
    replay: written.replay,
    linked: [linkedRowOf(created.seriesId, created.series, created.current)],
    course: buildCourseStatus(
      written.item,
      created.series,
      ctx.today,
      written.replay ? undefined : false,
    ),
  };
}

// ---------------------------------------------------------------------------
// Edit (005-D, CL-08)
// ---------------------------------------------------------------------------

/** Maps the result of a course transaction: committed -> the series; else the 409 of the record layer. */
async function settleCourseTx(
  result: CourseTxResult,
  scope: { sub: string; petId: string; recordId: string },
): Promise<PlainItem | undefined> {
  if (result.status === 'committed') return result.series;
  if (result.status === 'record_failed') {
    const reason = result.reasons.find((r) => r.code === 'ConditionalCheckFailed');
    return recordFailureOf({ item: reason?.item }, scope.sub);
  }
  // series_lost (the chain moved twice): answer the current record, the client reloads and retries (A5).
  throw new RecordVersionConflict(await getOwnedRecordItem(scope.sub, scope.petId, scope.recordId));
}

/** Best-effort re-seed of a stale chain after a course write (CL-09); never fails the request. */
async function reseedQuietly(input: {
  sub: string;
  petId: string;
  seriesId: string;
  series: PlainItem | undefined;
  now: Date;
  correlationId?: string | undefined;
}): Promise<void> {
  if (input.series?.state !== 'active') return;
  try {
    await reseedDoseChain({
      sub: input.sub,
      petId: input.petId,
      seriesId: input.seriesId,
      now: input.now,
      healCurrent: true,
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
    });
  } catch (err) {
    logger.warn('dose chain reseed failed', {
      event: 'DoseChainReseedFailed',
      correlationId: input.correlationId,
      petId: input.petId,
      seriesId: input.seriesId,
      errorName: err instanceof Error ? err.name : 'unknown',
    });
  }
}

const isEmptyPatchValue = (v: unknown): boolean => v === null || v === '';

/**
 * Course edit (`RecordUpdateExtensions.updateCourse`, CL-08): `dosageText`, `route`, `prescriber`, `notes`,
 * `doseEmails` and `end` at any time; `schedule` and `start` only while no dose is recorded (409
 * `course_has_recorded_doses`). `end` is checked against the STORED start when the patch has no start (A2: 365 days);
 * not before the latest recorded dose (`stop_before_recorded_dose`); a shortening into the past is `use_stop`. A stopped
 * course keeps its stop date: only the free fields change. The record and the series change in ONE transaction (A5).
 */
export async function updateCourse(
  ctx: UpdateContext,
  body: MedicationPatch,
): Promise<{ item: RecordItem; course: CourseStatus }> {
  const { sub, petId, recordId, stored, today } = ctx;
  const nowIso = ctx.now.toISOString();
  const seriesId = str(stored.doseSeriesId) ?? courseSeriesId(sub, recordId);
  const stoppedOn = str(stored.stoppedOn);
  const storedStart = String(stored.start ?? stored.date);
  const storedEnd = stored.end as CourseEnd;
  const storedSchedule = stored.schedule as DoseSchedule;
  const storedLast = str(stored.lastDay) ?? null;

  const start = body.start ?? storedStart;
  const schedule = body.schedule ?? storedSchedule;
  const end = body.end ?? storedEnd;
  const startChanged = start !== storedStart;
  const scheduleChanged = !isDeepStrictEqual(schedule, storedSchedule);
  const newLast = courseLastDay(start, end);
  const lastDayChanged = newLast !== storedLast;
  const endTouched = body.end !== undefined || startChanged;

  const issues = courseIssues({ start, end, today, startChanged, endChecked: endTouched });
  if (body.dosageText !== undefined && BAD_DOSAGE_CHARS.test(body.dosageText)) {
    issues.push(issue(['dosageText'], 'invalid_characters'));
  }
  if (stoppedOn !== undefined) {
    // A stopped course keeps its dates and schedule (the stop is final).
    if (startChanged) issues.push(issue(['start'], 'out_of_range'));
    if (scheduleChanged) issues.push(issue(['schedule'], 'out_of_range'));
    if (lastDayChanged) issues.push(issue(['end'], 'out_of_range'));
  }
  if (issues.length > 0) throw validationFailed(issues);

  // Recorded doses matter only for a new schedule or start, and for a new last day (A2, CL-08).
  const replace = startChanged || scheduleChanged;
  let hasRecorded: boolean | undefined;
  if (replace || lastDayChanged) {
    const recorded = (await listStoredDoses(petId, seriesId)).filter(isRecorded);
    hasRecorded = recorded.length > 0;
    if (replace && hasRecorded) {
      throw new ResourceReadOnlyError({ details: { reason: 'course_has_recorded_doses' } });
    }
    if (lastDayChanged && newLast !== null) {
      const latest = recorded.reduce(
        (max, o) => (String(o.dueDate) > max ? String(o.dueDate) : max),
        '',
      );
      const shortened = storedLast === null || newLast < storedLast;
      if (latest !== '' && newLast < latest) {
        throw validationFailed([issue(['end'], 'stop_before_recorded_dose')]);
      }
      if (shortened && newLast < today) throw validationFailed([issue(['end'], 'use_stop')]);
    }
  }

  // The record's changes.
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  if (body.medication !== undefined) set.medication = body.medication;
  if (body.dosageText !== undefined) set.dosageText = body.dosageText;
  for (const field of ['route', 'prescriber', 'vetContactId', 'notes'] as const) {
    const value: unknown = body[field];
    if (value === undefined) continue;
    if (isEmptyPatchValue(value)) remove.push(field);
    else set[field] = value;
  }
  await assertVetContact(sub, set.vetContactId);
  if (body.doseEmails !== undefined) set.doseEmails = body.doseEmails;
  if (body.schedule !== undefined) set.schedule = body.schedule;
  if (body.end !== undefined) set.end = body.end;
  if (startChanged) {
    set.start = start;
    set.date = start;
    Object.assign(
      set,
      lsi1.recordByDate(start, recordId),
      lsi2.recordByCategory('medication', start, recordId),
    );
  }
  if (body.end !== undefined || startChanged) {
    if (newLast === null) {
      if (storedLast !== null) remove.push('lastDay');
    } else set.lastDay = newLast;
  }
  const search = searchTextChange(stored, mergeChanges(stored, { set, remove }));
  if (search.set !== undefined) set.searchText = search.set;
  if (search.remove === true) remove.push('searchText');

  const recordUpdate = {
    sub,
    petId,
    recordId,
    expectedVersion: ctx.expectedVersion,
    set,
    remove,
    now: nowIso,
  };
  const after = applyRecordUpdate(stored, set, remove, nowIso);

  // The series' changes (snapshots, channels, last day).
  const patch: DoseSeriesPatch = {};
  if (body.medication !== undefined && body.medication !== stored.medication) {
    patch.title = body.medication;
  }
  if (body.dosageText !== undefined && body.dosageText !== stored.dosageText) {
    patch.dosageText = body.dosageText;
  }
  if (body.doseEmails !== undefined && body.doseEmails !== (stored.doseEmails === true)) {
    patch.channels = channelsOf(body.doseEmails);
  }
  if (stoppedOn === undefined && lastDayChanged && !replace) patch.courseEnd = newLast;

  if (!replace && Object.keys(patch).length === 0) {
    const updated = await updateRecordItem(recordUpdate);
    // CL-09: every course write re-seeds a stale chain, also a notes-only edit (best effort).
    await reseedQuietly({
      sub,
      petId,
      seriesId,
      series: await getSeriesItem(petId, seriesId),
      now: ctx.now,
      correlationId: ctx.correlationId,
    });
    return { item: updated, course: await courseStatusFor(updated, today) };
  }

  const recordItems: TransactItems = [recordUpdateTransactItem(recordUpdate)];
  const context = {
    sub,
    petId,
    seriesId,
    recordId,
    recordItems,
    now: ctx.now,
    ...(ctx.correlationId === undefined ? {} : { correlationId: ctx.correlationId }),
  };
  const run = (): Promise<CourseTxResult> =>
    replace
      ? replaceDoseSeries({
          ...context,
          schedule,
          start,
          courseEnd: stoppedOn ?? newLast,
          patch: {
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(patch.dosageText === undefined ? {} : { dosageText: patch.dosageText }),
            ...(patch.channels === undefined ? {} : { channels: patch.channels }),
          },
        })
      : // A6: a stopped course is never re-activated by an `end` edit (the series cannot tell stopped from ended).
        updateDoseSeries({ ...context, patch, reactivate: stoppedOn === undefined });

  let result: CourseTxResult;
  try {
    result = await run();
  } catch (err) {
    // A missing dose series is re-created from the stored record, then the edit runs once more (CL-08 repair).
    if (!(err instanceof NotFoundError) || (await getSeriesItem(petId, seriesId)) !== undefined) {
      throw err;
    }
    await ensureSeries({
      sub,
      petId,
      item: stored,
      now: ctx.now,
      correlationId: ctx.correlationId,
    });
    result = await run();
  }
  const series = await settleCourseTx(result, { sub, petId, recordId });
  await reseedQuietly({
    sub,
    petId,
    seriesId,
    series,
    now: ctx.now,
    correlationId: ctx.correlationId,
  });
  return { item: after, course: buildCourseStatus(after, series, today, hasRecorded) };
}

// ---------------------------------------------------------------------------
// Stop (005-D)
// ---------------------------------------------------------------------------

export interface StopCourseServiceInput {
  sub: string;
  petId: string;
  recordId: string;
  /** Version of the `If-Match` header. */
  expectedVersion: number;
  /** Parsed `StopCourseInput`. */
  body: StopCourseInput;
  now?: Date;
  correlationId?: string;
}

/**
 * `POST .../stop` (FR-074): `stoppedOn` from `start` to today and not before the latest recorded dose
 * (`stop_before_recorded_dose`). The record (`stoppedOn`, `stopReason`) and the series (`courseEnd = stoppedOn`, the
 * current dose removed when it is after the stop) change in one transaction; the record's version is the lock.
 */
export async function stopCourse(input: StopCourseServiceInput): Promise<RecordView> {
  const { sub, petId, recordId, body } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  await loadOwnedPet(sub, petId, { requireActive: true });
  const owner = await readRecordOwnerContext(sub);
  const today = todayInZone(owner.timeZone, now);
  const stored = await getOwnedRecordItem(sub, petId, recordId);
  if (stored.category !== 'medication') {
    throw new ResourceReadOnlyError({ details: { reason: 'not_a_course' } });
  }
  if (Number(stored.version) !== input.expectedVersion) throw await recordConflict(stored, today);

  const seriesId = str(stored.doseSeriesId) ?? courseSeriesId(sub, recordId);
  const issues: ValidationIssue[] = [];
  const recorded = (await listStoredDoses(petId, seriesId)).filter(isRecorded);
  const latest = recorded.reduce(
    (max, o) => (String(o.dueDate) > max ? String(o.dueDate) : max),
    '',
  );
  if (str(stored.stoppedOn) !== undefined) issues.push(issue(['stoppedOn'], 'out_of_range'));
  else if (body.stoppedOn < String(stored.start) || body.stoppedOn > today) {
    issues.push(issue(['stoppedOn'], 'out_of_range'));
  } else if (latest !== '' && body.stoppedOn < latest) {
    issues.push(issue(['stoppedOn'], 'stop_before_recorded_dose'));
  }
  if (issues.length > 0) throw validationFailed(issues);

  const set: Record<string, unknown> = { stoppedOn: body.stoppedOn };
  if (str(body.reason) !== undefined) set.stopReason = body.reason;
  const remove =
    str(body.reason) === undefined && stored.stopReason !== undefined ? ['stopReason'] : [];
  const recordUpdate = {
    sub,
    petId,
    recordId,
    expectedVersion: input.expectedVersion,
    set,
    remove,
    now: nowIso,
  };
  const after = applyRecordUpdate(stored, set, remove, nowIso);

  try {
    const run = (): Promise<CourseTxResult> =>
      endDoseSeries({
        sub,
        petId,
        seriesId,
        recordId,
        recordItems: [recordUpdateTransactItem(recordUpdate)],
        stoppedOn: body.stoppedOn,
        now,
        ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      });
    let series: PlainItem | undefined;
    try {
      series = await settleCourseTx(await run(), { sub, petId, recordId });
      await reseedQuietly({
        sub,
        petId,
        seriesId,
        series,
        now,
        correlationId: input.correlationId,
      });
    } catch (err) {
      if (!(err instanceof NotFoundError) || (await getSeriesItem(petId, seriesId)) !== undefined) {
        throw err;
      }
      // No dose series (lost): the stop only needs the record.
      await updateRecordItem(recordUpdate);
    }
    logger.info('health record written', {
      event: 'RecordWritten',
      correlationId: input.correlationId,
      petId,
      category: 'medication',
      op: 'stop',
      outcome: 'stopped',
    });
    return await loadRecordView(after, {
      today,
      course: buildCourseStatus(after, series, today, recorded.length > 0),
    });
  } catch (err) {
    if (err instanceof RecordVersionConflict) throw await recordConflict(err.current, today);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Doses list (AP-15) and repair
// ---------------------------------------------------------------------------

export interface ListCourseDosesInput {
  sub: string;
  petId: string;
  recordId: string;
  /** Local dates, `to - from` at most 92 days (validated by the route schema). */
  from: string;
  to: string;
  now?: Date;
}

/**
 * `GET .../doses` (AP-15): the doses of the course in `[from, to]`, stored ones replacing their projected twins (the
 * LSI1 read is strongly consistent, A12), wrapped with the record's `medication` and `dosageText` (verbatim). A course
 * whose dose series is missing is projected from the record's schedule (nothing stored, `projected: true`).
 */
export async function listCourseDoses(input: ListCourseDosesInput): Promise<DoseList> {
  const { sub, petId, recordId } = input;
  const now = input.now ?? new Date();
  await loadOwnedPet(sub, petId);
  const stored = await getOwnedRecordItem(sub, petId, recordId);
  if (stored.category !== 'medication') {
    throw new ResourceReadOnlyError({ details: { reason: 'not_a_course' } });
  }
  const owner = await readRecordOwnerContext(sub);
  const seriesId = str(stored.doseSeriesId) ?? courseSeriesId(sub, recordId);
  const wrap = (today: string, items: DoseList['items']): DoseList => ({
    recordId,
    medication: String(stored.medication),
    dosageText: String(stored.dosageText),
    today,
    items,
  });
  try {
    const listed = await listDoses({
      sub,
      petId,
      seriesId,
      from: input.from,
      to: input.to,
      now,
      zone: owner.timeZone,
    });
    return wrap(listed.today, listed.items);
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
  }
  const today = todayInZone(owner.timeZone, now);
  const items = expandDoses(
    stored.schedule as DoseSchedule,
    String(stored.start),
    seriesEndOf(stored),
    input.from,
    input.to,
    RECORD_LIMITS.dosesMaxItems,
  ).map((d) => ({
    occurrenceId: encodeOccurrenceRef({ petId, seriesId, seq: d.seq }),
    seq: d.seq,
    dueDate: d.dueDate,
    dueTime: d.dueTime,
    state: doseDisplayState(undefined, d.dueDate, today, 'active'),
    projected: true,
    version: 0,
  }));
  return wrap(today, items);
}

export interface RepairCourseInput {
  sub: string;
  petId: string;
  recordId: string;
  now?: Date;
  correlationId?: string;
}

/**
 * Repair of a course whose dose series is missing (a crash between the two steps of a create, CL-08): re-runs the
 * series creation with the stored ids (idempotent). An existing series only gets its chain healed (re-seed).
 */
export async function repairCourse(input: RepairCourseInput): Promise<RecordView> {
  const { sub, petId, recordId } = input;
  const now = input.now ?? new Date();
  await loadOwnedPet(sub, petId, { requireActive: true });
  const owner = await readRecordOwnerContext(sub);
  const today = todayInZone(owner.timeZone, now);
  const stored = await getOwnedRecordItem(sub, petId, recordId);
  if (stored.category !== 'medication') {
    throw new ResourceReadOnlyError({ details: { reason: 'not_a_course' } });
  }
  const seriesId = str(stored.doseSeriesId) ?? courseSeriesId(sub, recordId);
  const existing = await getSeriesItem(petId, seriesId);
  let series: PlainItem | undefined = existing;
  if (existing === undefined) {
    series = (
      await ensureSeries({ sub, petId, item: stored, now, correlationId: input.correlationId })
    ).series;
    logger.info('course repaired', { event: 'CourseRepaired', petId, recordId, seriesId });
  } else {
    await reseedQuietly({
      sub,
      petId,
      seriesId,
      series: existing,
      now,
      correlationId: input.correlationId,
    });
    series = (await getSeriesItem(petId, seriesId)) ?? existing;
  }
  return loadRecordView(stored, { today, course: buildCourseStatus(stored, series, today) });
}
