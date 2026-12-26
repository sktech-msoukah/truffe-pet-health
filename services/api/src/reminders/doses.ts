// Dose engine of medication courses (005 CL-08, CL-09; data-model 2.2, 2.3, 4, 5.1, 5.2, 10.9 A3 to A7)
// [US-027] [FR-071] [FR-072] [FR-074] [NFR-034].
// A course owns ONE `ReminderSeries` with `kind = 'dose'` (`managedBy = 'record'`). Only the CURRENT dose is stored
// `pending` (with its single lead-0 entry); every other dose is projected (`expandDoses`) or stored once marked.
//
// Interface (called by records/courses.ts (T014), the sender hook (T013) and the occurrence routes):
//   createDoseSeries      005-K   transaction META check + RSER + current OCC, then the entry; replay heals the entry
//   advanceDoseChain      005-J   sender hook: `advanceDoseChain({ sub, petId, seriesId, seq })` after the entry of dose k
//   reseedDoseChain       005-L   heals a stale chain; re-activates an `ended` series when `end` is extended (A6)
//   markPastDose          005-H   done/skip of a dose before the current one (Put OCC, `attribute_not_exists`)
//   closeCurrentDose      005-I   done/skip of the current dose; the next dose is chosen after `slotFloor(now)` (A4)
//   updateDoseSeries      005-D   snapshots (title, dosageText, channels) and `end` edits (A5, A6)
//   endDoseSeries         005-D   stop: `courseEnd = stoppedOn`, current dose removed when after it (A5)
//   replaceDoseSeries             new schedule/start (only while no dose is recorded), current dose replaced (A5)
//   listDoses             AP-15   stored doses replace projected ones (strongly consistent)
//   classifyDose, buildDoseEntryItem, syncDoseEntries   pure/idempotent helpers
// Course edits take the record's own writes as `recordItems` (placed FIRST in the same TransactWriteItems) and answer
// a union (`committed` | `record_failed` | `series_lost`) so the record layer maps its own condition failures.
// Send slots always come from `doseSendSlot` (A3). Every next dose is chosen with the SAME `now` that the entry builder
// uses for its "slot after the current slot" check (A4), so a chosen dose is never dropped. Condition-failure items are
// read only through platform/ddb-errors.ts. No Scan. Logs: ids, seqs and outcome codes, never texts or dosage.
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Dose } from '@truffe-pet-health/shared/api/records';
import {
  MAIN_INDEX,
  TTL_SECONDS,
  encodeOccurrenceRef,
  gsi1,
  gsi2,
  keys,
  slotFloor,
  slotToDate,
  ttlFrom,
  type OccurrenceRef,
} from '@truffe-pet-health/shared/model/keys';
import { RECORD_LIMITS } from '@truffe-pet-health/shared/records/limits';
import {
  doseSendSlot,
  doseSlot,
  expandDoses,
  firstSeqAfter,
  localToUtc,
  type DoseSchedule,
  type DoseSlot,
} from '@truffe-pet-health/shared/time/index';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { isConditionFailed, transact } from '../pets/common.ts';
import {
  cancellationReasons,
  type CancellationReason,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import { NotFoundError, ResourceReadOnlyError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import {
  readPlanningProfile,
  replaceEntries,
  type EntryItem,
  type PlanningProfile,
} from '../notifications/materialise.ts';
import {
  buildOccurrenceItem,
  buildSeriesItem,
  getOccurrenceItem,
  getSeriesItem,
} from './series.ts';

export type TransactItems = NonNullable<Parameters<typeof transact>[0]>;

const MAX_QUERY_PAGES = 10;
const MEDICATION = 'medication';

// ---------------------------------------------------------------------------
// Series accessors (pure)
// ---------------------------------------------------------------------------

export const isDoseSeries = (series: PlainItem): boolean => series.kind === 'dose';

export interface DosePlan {
  schedule: DoseSchedule;
  /** First local day of the course. */
  start: string;
  /** Last local day (`stoppedOn` after a stop), null = ongoing. */
  courseEnd: string | null;
}

/** Schedule, start and last day of a stored dose series. */
export function dosePlanOf(series: PlainItem): DosePlan {
  return {
    schedule: series.doseSchedule as DoseSchedule,
    start: String(series.courseStart ?? series.anchorDate),
    courseEnd: typeof series.courseEnd === 'string' ? series.courseEnd : null,
  };
}

/** Slot (local date and time) of dose `seq`, or null past the course end. */
export function doseSlotOf(series: PlainItem, seq: number): DoseSlot | null {
  const plan = dosePlanOf(series);
  return doseSlot(plan.schedule, plan.start, seq, plan.courseEnd);
}

/**
 * The next dose to plan: the first seq (not before `minSeq`) whose send slot is after `slotFloor(now)` (A4). Null when
 * the course has none (the series ends).
 */
export function nextDoseSeq(plan: DosePlan, zone: string, now: Date, minSeq = 1): number | null {
  const seq = firstSeqAfter(plan.schedule, plan.start, plan.courseEnd, now, zone);
  if (seq === null) return null;
  const chosen = Math.max(seq, minSeq);
  return doseSlot(plan.schedule, plan.start, chosen, plan.courseEnd) === null ? null : chosen;
}

const seriesIdOf = (series: PlainItem): string => String(series.SK).slice('RSER#'.length);
const refOf = (series: PlainItem, seq: number): OccurrenceRef => ({
  petId: String(series.petId),
  seriesId: seriesIdOf(series),
  seq,
});
const asStrings = (value: unknown): string[] =>
  value instanceof Set
    ? [...(value as Set<string>)]
    : Array.isArray(value)
      ? (value as string[])
      : [];

// ---------------------------------------------------------------------------
// Classification of a dose against the chain (CL-09)
// ---------------------------------------------------------------------------

export type DoseClass =
  /** `seq = currentSeq` and dated today or earlier. */
  | 'current'
  /** `seq` before the current dose (or the series has none) and dated on or before today. */
  | 'past'
  /** A dose on a later day (also the current dose when it lies on a later day): `dose_in_future`. */
  | 'future_day'
  /** A dose of today after the current one: `dose_not_current`. */
  | 'later_today'
  /** Not a dose of this course (past the end, or `seq` < 1). */
  | 'missing';

/** Where dose `seq` stands against the chain of `series`, for the owner's `today`. */
export function classifyDose(series: PlainItem, seq: number, today: string): DoseClass {
  const slot = doseSlotOf(series, seq);
  if (slot === null) return 'missing';
  const currentSeq = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
  if (slot.dueDate > today) return 'future_day';
  if (currentSeq === undefined || seq < currentSeq) return 'past';
  return seq === currentSeq ? 'current' : 'later_today';
}

// ---------------------------------------------------------------------------
// Builders: occurrence and entry
// ---------------------------------------------------------------------------

/** A stored dose occurrence (the current dose: pending). */
export function buildDoseOccurrence(input: {
  sub: string;
  series: PlainItem;
  seq: number;
  slot: DoseSlot;
  nowIso: string;
}): PlainItem {
  return buildOccurrenceItem({
    sub: input.sub,
    ref: refOf(input.series, input.seq),
    title: String(input.series.title),
    category: MEDICATION,
    dueDate: input.slot.dueDate,
    dueTime: input.slot.dueTime,
    now: input.nowIso,
  });
}

/**
 * The single lead-0 entry of dose `seq` (data-model 2.4). Its slot is the dose's SEND slot (`doseSendSlot`, strictly
 * increasing, A3). Null when that slot is not after `slotFloor(now)` (the materialiser would drop it): callers choose
 * `seq` with `nextDoseSeq(…, now)` so it is not null.
 */
export function buildDoseEntryItem(input: {
  sub: string;
  series: PlainItem;
  seq: number;
  profile: PlanningProfile;
  now: Date;
}): EntryItem | null {
  const { sub, series, seq, profile, now } = input;
  const plan = dosePlanOf(series);
  const slotLocal = doseSlot(plan.schedule, plan.start, seq, plan.courseEnd);
  if (slotLocal === null) return null;
  const slot = doseSendSlot(plan.schedule, plan.start, seq, profile.timeZone);
  if (slot <= slotFloor(now)) return null;
  const exact = localToUtc(slotLocal.dueDate, slotLocal.dueTime, profile.timeZone);
  const sendAt = slotFloor(exact) === slot ? exact : slotToDate(slot);
  const ref = refOf(series, seq);
  const key = keys.notificationEntry(sub, ref, 0);
  return {
    ...key,
    ...gsi2.slot(slot, sub, key.SK),
    entityType: 'NotificationEntry',
    kind: 'reminder',
    status: 'pending',
    channels: new Set(asStrings(series.channels)),
    petId: ref.petId,
    occurrenceId: encodeOccurrenceRef(ref),
    localDate: slotLocal.dueDate,
    localTime: slotLocal.dueTime,
    sendAtUtc: sendAt.toISOString(),
    slot,
    computedWith: { timeZone: profile.timeZone, sendTime: profile.sendTime },
    attempts: 0,
    expiresAt: ttlFrom(sendAt, TTL_SECONDS.pendingEntry),
    createdAt: now.toISOString(),
    version: 1,
  };
}

/** Puts the entry only when absent (a sent or finalised entry is never overwritten). */
async function putEntryIfAbsent(item: EntryItem | null): Promise<boolean> {
  if (item === null) return false;
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: item,
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/**
 * Rewrites the entries of one dose occurrence from its stored state: planned only for the pending current dose of an
 * active series (`replaceEntries`: unchanged entries are left alone, stale pending ones are deleted).
 */
export async function syncDoseEntries(
  sub: string,
  series: PlainItem,
  occurrence: PlainItem,
  profile: PlanningProfile,
  now: Date,
): Promise<void> {
  const seq = Number(occurrence.seq);
  const planned =
    series.state === 'active' && occurrence.state === 'pending' && series.currentSeq === seq;
  const item = planned ? buildDoseEntryItem({ sub, series, seq, profile, now }) : null;
  await replaceEntries(sub, refOf(series, seq), item === null ? [] : [item]);
}

const metaCheck = (sub: string, petId: string): TransactItems[number] => ({
  ConditionCheck: {
    TableName: mainTableName(),
    Key: keys.pet(petId),
    ConditionExpression: 'ownerId = :sub AND #status = :active',
    ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

/** A failed META check: owner or missing -> 404, not active -> 409 `pet_not_active`. */
function failMeta(sub: string, item: PlainItem | undefined): never {
  if (item?.ownerId !== sub || item.status === 'deleting') throw new NotFoundError();
  throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
}

const putOcc = (item: PlainItem): TransactItems[number] => ({
  Put: {
    TableName: mainTableName(),
    Item: item,
    ConditionExpression: 'attribute_not_exists(PK)',
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

const checkPendingOcc = (ref: OccurrenceRef): TransactItems[number] => ({
  ConditionCheck: {
    TableName: mainTableName(),
    Key: keys.reminderOccurrence(ref),
    ConditionExpression: 'attribute_exists(PK) AND #state = :pending',
    ExpressionAttributeNames: { '#state': 'state' },
    ExpressionAttributeValues: { ':pending': 'pending' },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

const deletePendingOcc = (ref: OccurrenceRef): TransactItems[number] => ({
  Delete: {
    TableName: mainTableName(),
    Key: keys.reminderOccurrence(ref),
    ConditionExpression: '#state = :pending',
    ExpressionAttributeNames: { '#state': 'state' },
    ExpressionAttributeValues: { ':pending': 'pending' },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

const failed = (r: CancellationReason | undefined): boolean => r?.code === 'ConditionalCheckFailed';

/** `SET`/`REMOVE` of a series that ends: no current dose, no GSI1 key (sparse). */
const ENDED_SERIES_KEYS = 'currentSeq, GSI1PK, GSI1SK';

// ---------------------------------------------------------------------------
// Create (005-K)
// ---------------------------------------------------------------------------

export interface CreateDoseSeriesInput {
  sub: string;
  petId: string;
  /** The course record: `sourceRecordId` (required). */
  recordId: string;
  /** Deterministic id: `seriesId = idFromKey(sub, 'dose', key)`. Never logged. */
  key: string;
  /** Snapshots of the record (CL-08). `dosageText` is stored byte for byte. */
  title: string;
  dosageText: string;
  schedule: DoseSchedule;
  /** First local day. */
  start: string;
  /** Last local day, null = ongoing. */
  courseEnd: string | null;
  /** `['inapp']` or `['inapp', 'email']` (`doseEmails`). */
  channels: readonly string[];
  now?: Date;
  correlationId?: string;
}

export interface CreateDoseSeriesResult {
  seriesId: string;
  /** True when the same key had already created this series. */
  replay: boolean;
  series: PlainItem;
  /** The stored current dose, null when the course has no dose after now (the series is `ended`). */
  current: PlainItem | null;
}

/** The series item of a new course: active with a current dose, or `ended` without one. */
function buildDoseSeries(
  input: CreateDoseSeriesInput,
  seriesId: string,
  nextSeq: number | null,
  nowIso: string,
): PlainItem {
  const item: PlainItem = {
    ...buildSeriesItem({
      sub: input.sub,
      petId: input.petId,
      seriesId,
      kind: 'dose',
      title: input.title,
      category: MEDICATION,
      anchorDate: input.start,
      recurrence: { type: 'none' },
      repeatFrom: 'due',
      leadDays: [0],
      channels: input.channels,
      sourceRecordId: input.recordId,
      now: nowIso,
    }),
    managedBy: 'record',
    dosageText: input.dosageText,
    doseSchedule: input.schedule,
    courseStart: input.start,
    ...(input.courseEnd === null ? {} : { courseEnd: input.courseEnd }),
  };
  if (nextSeq === null) {
    item.state = 'ended';
    delete item.currentSeq;
    delete item.GSI1PK;
    delete item.GSI1SK;
  } else item.currentSeq = nextSeq;
  return item;
}

/**
 * Creates the dose series of a course with its current dose (the first dose after the current slot) and its entry. A
 * retry hits `attribute_not_exists(PK)` and answers the existing series (replay wins over every other reason); a
 * replay rewrites the missing entry, so a crash between the commit and the entry heals on the client's retry.
 */
export async function createDoseSeries(
  input: CreateDoseSeriesInput,
): Promise<CreateDoseSeriesResult> {
  const { sub, petId } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const pet = await loadOwnedPet(sub, petId);
  const seriesId = idFromKey(sub, 'dose', input.key);
  const profile = await readPlanningProfile(sub);

  const replayOf = async (existing: PlainItem): Promise<CreateDoseSeriesResult> => {
    if (existing.ownerId !== sub) throw new NotFoundError();
    const series = (await getSeriesItem(petId, seriesId)) ?? existing;
    let current: PlainItem | null = null;
    if (series.state === 'active' && typeof series.currentSeq === 'number') {
      current = (await getOccurrenceItem(refOf(series, series.currentSeq))) ?? null;
      if (current?.state === 'pending') {
        await putEntryIfAbsent(
          buildDoseEntryItem({ sub, series, seq: series.currentSeq, profile, now }),
        );
      }
    }
    return { seriesId, replay: true, series, current };
  };

  if (pet.status !== 'active') {
    const existing = await getSeriesItem(petId, seriesId);
    if (existing !== undefined) return replayOf(existing);
    throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
  }

  const plan: DosePlan = {
    schedule: input.schedule,
    start: input.start,
    courseEnd: input.courseEnd,
  };
  const nextSeq = nextDoseSeq(plan, profile.timeZone, now);
  const series = buildDoseSeries(input, seriesId, nextSeq, nowIso);
  const slot = nextSeq === null ? null : doseSlotOf(series, nextSeq);
  const occurrence =
    nextSeq === null || slot === null
      ? null
      : buildDoseOccurrence({ sub, series, seq: nextSeq, slot, nowIso });

  try {
    await transact([
      metaCheck(sub, petId),
      {
        Put: {
          TableName: mainTableName(),
          Item: series,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      ...(occurrence === null
        ? []
        : [
            {
              Put: {
                TableName: mainTableName(),
                Item: occurrence,
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ]),
    ]);
  } catch (err) {
    const [metaReason, seriesReason] = cancellationReasons(err);
    if (failed(seriesReason) && seriesReason?.item !== undefined)
      return replayOf(seriesReason.item);
    if (failed(metaReason)) failMeta(sub, metaReason?.item);
    throw err;
  }

  if (nextSeq !== null) {
    await putEntryIfAbsent(buildDoseEntryItem({ sub, series, seq: nextSeq, profile, now }));
  }
  logger.info('dose series created', {
    event: 'DoseSeriesCreated',
    correlationId: input.correlationId,
    petId,
    seriesId,
    ended: nextSeq === null,
  });
  return { seriesId, replay: false, series, current: occurrence };
}

// ---------------------------------------------------------------------------
// The chain step (shared by 005-J and 005-L)
// ---------------------------------------------------------------------------

type MoveResult = 'moved' | 'lost';

/**
 * One chain transaction: `currentSeq` k -> `nextSeq` (or the series ends), the stored k removed and the next one
 * put. The series condition is `currentSeq = :k AND #state = :active` (never the version): a lost condition is a
 * no-op. A missing or closed k (nothing to delete) is retried without the delete; an existing pending next becomes a
 * ConditionCheck.
 */
async function moveChain(input: {
  sub: string;
  series: PlainItem;
  k: number;
  nextSeq: number | null;
  nextOcc: PlainItem | null;
  nowIso: string;
}): Promise<MoveResult> {
  const { sub, series, k, nextSeq, nextOcc, nowIso } = input;
  const petId = String(series.petId);
  let withDelete = true;
  let variant: 'put' | 'check' = 'put';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const seriesUpdate: TransactItems[number] = {
      Update: {
        TableName: mainTableName(),
        Key: keys.reminderSeries(petId, seriesIdOf(series)),
        UpdateExpression:
          nextSeq === null
            ? `SET #state = :ended, updatedAt = :now, #version = #version + :one REMOVE ${ENDED_SERIES_KEYS}`
            : 'SET currentSeq = :next, updatedAt = :now, #version = #version + :one',
        ConditionExpression: 'currentSeq = :k AND #state = :active AND ownerId = :sub',
        ExpressionAttributeNames: { '#state': 'state', '#version': 'version' },
        ExpressionAttributeValues: {
          ':k': k,
          ':active': 'active',
          ':sub': sub,
          ':now': nowIso,
          ':one': 1,
          ...(nextSeq === null ? { ':ended': 'ended' } : { ':next': nextSeq }),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    };
    const items: TransactItems = [seriesUpdate];
    if (withDelete) items.push(deletePendingOcc(refOf(series, k)));
    const nextIndex = items.length;
    if (nextOcc !== null && nextSeq !== null) {
      items.push(variant === 'put' ? putOcc(nextOcc) : checkPendingOcc(refOf(series, nextSeq)));
    }
    try {
      await transact(items);
      return 'moved';
    } catch (err) {
      const reasons = cancellationReasons(err);
      if (failed(reasons[0])) return 'lost';
      if (withDelete && failed(reasons[1])) {
        withDelete = false;
        continue;
      }
      if (nextSeq !== null && failed(reasons[nextIndex])) {
        const existing =
          reasons[nextIndex]?.item ?? (await getOccurrenceItem(refOf(series, nextSeq)));
        if (existing?.state === 'pending' && variant === 'put') {
          variant = 'check';
          continue;
        }
      }
      throw err;
    }
  }
  throw new Error('dose chain step did not settle');
}

const seriesAfterMove = (series: PlainItem, nextSeq: number | null, nowIso: string): PlainItem => {
  const out: PlainItem = {
    ...series,
    updatedAt: nowIso,
    version: Number(series.version) + 1,
  };
  if (nextSeq === null) {
    out.state = 'ended';
    delete out.currentSeq;
    delete out.GSI1PK;
    delete out.GSI1SK;
  } else out.currentSeq = nextSeq;
  return out;
};

// ---------------------------------------------------------------------------
// Chain step of the sender (005-J)
// ---------------------------------------------------------------------------

export interface AdvanceDoseChainInput {
  sub: string;
  petId: string;
  seriesId: string;
  /** Seq `k` of the entry that the sender just processed (from the entry's occurrence ref). */
  seq: number;
  /** ONE clock read per step: shared by the choice of the next dose and the entry's "after the current slot" check. */
  now?: Date;
  correlationId?: string;
}

export type DoseChainOutcome = 'advanced' | 'ended' | 'superseded';

export interface AdvanceDoseChainResult {
  outcome: DoseChainOutcome;
  /** The new current dose (outcome `advanced`). */
  nextSeq?: number;
}

/**
 * After the entry of dose `seq` was processed (sent, or skipped for any reason except `PET_NOT_ACTIVE`, user or series
 * not active, `NOT_PENDING`): one transaction moves `currentSeq` to the next dose (the first after `slotFloor(now)`),
 * or ends the series. A lost condition (`currentSeq <> seq`, series not active) is a no-op `superseded`. Throws on a
 * storage error (the sender logs `DoseChainAdvanced { outcome: 'error' }`; `reseedDoseChain` heals).
 */
export async function advanceDoseChain(
  input: AdvanceDoseChainInput,
): Promise<AdvanceDoseChainResult> {
  const { sub, petId, seriesId, seq } = input;
  const now = input.now ?? new Date();
  const log = (outcome: DoseChainOutcome | 'error'): void =>
    logger.info('dose chain step', {
      event: 'DoseChainAdvanced',
      correlationId: input.correlationId,
      petId,
      seriesId,
      seq,
      outcome,
    });
  const series = await getSeriesItem(petId, seriesId);
  if (
    series?.ownerId !== sub ||
    !isDoseSeries(series) ||
    series.state !== 'active' ||
    series.currentSeq !== seq
  ) {
    log('superseded');
    return { outcome: 'superseded' };
  }
  const profile = await readPlanningProfile(sub);
  const nowIso = now.toISOString();
  const nextSeq = nextDoseSeq(dosePlanOf(series), profile.timeZone, now, seq + 1);
  const slot = nextSeq === null ? null : doseSlotOf(series, nextSeq);
  const nextOcc =
    nextSeq === null || slot === null
      ? null
      : buildDoseOccurrence({ sub, series, seq: nextSeq, slot, nowIso });
  let moved: MoveResult;
  try {
    moved = await moveChain({ sub, series, k: seq, nextSeq, nextOcc, nowIso });
  } catch (err) {
    log('error');
    throw err;
  }
  if (moved === 'lost') {
    log('superseded');
    return { outcome: 'superseded' };
  }
  if (nextSeq !== null) {
    await putEntryIfAbsent(
      buildDoseEntryItem({
        sub,
        series: seriesAfterMove(series, nextSeq, nowIso),
        seq: nextSeq,
        profile,
        now,
      }),
    );
  }
  log(nextSeq === null ? 'ended' : 'advanced');
  return nextSeq === null ? { outcome: 'ended' } : { outcome: 'advanced', nextSeq };
}

// ---------------------------------------------------------------------------
// Course transactions (A5): the record's writes first, the series after, one retry
// ---------------------------------------------------------------------------

export type CourseTxResult =
  | { status: 'committed'; series: PlainItem }
  /** An item of `recordItems` failed its condition: map it with the ddb-errors reasons (version, status...). */
  | { status: 'record_failed'; reasons: CancellationReason[] }
  /** The series or occurrence condition failed twice (after one re-read): answer 409 with the current record. */
  | { status: 'series_lost'; series: PlainItem | undefined };

type CourseBuild =
  | { items: TransactItems; after: PlainItem; post?: () => Promise<void> }
  | { noop: true; after: PlainItem };

/**
 * Runs `recordItems` + the series items built from the fresh series. A cancellation caused only by the series or its
 * occurrence (the chain moved) re-reads the series and retries once (A5).
 */
async function runCourseTx(input: {
  petId: string;
  seriesId: string;
  recordItems: TransactItems;
  build: (series: PlainItem) => CourseBuild | Promise<CourseBuild>;
  series?: PlainItem;
}): Promise<CourseTxResult> {
  let series = input.series ?? (await getSeriesItem(input.petId, input.seriesId));
  const recordCount = input.recordItems.length;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (series === undefined) throw new NotFoundError();
    const built = await input.build(series);
    const items: TransactItems =
      'noop' in built ? [...input.recordItems] : [...input.recordItems, ...built.items];
    if (items.length === 0) return { status: 'committed', series: built.after };
    try {
      await transact(items);
      if ('post' in built && built.post !== undefined) await built.post();
      return { status: 'committed', series: built.after };
    } catch (err) {
      const reasons = cancellationReasons(err);
      if (reasons.slice(0, recordCount).some((r) => failed(r))) {
        return { status: 'record_failed', reasons };
      }
      if (!reasons.slice(recordCount).some((r) => failed(r))) throw err;
      series = await getSeriesItem(input.petId, input.seriesId);
    }
  }
  return { status: 'series_lost', series };
}

export interface DoseCourseContext {
  sub: string;
  petId: string;
  seriesId: string;
  /** The course record: the series condition is `sourceRecordId = :rid`. */
  recordId: string;
  /** The record's own transaction items, placed first (conditions on the record's version and status). */
  recordItems?: TransactItems;
  now?: Date;
  correlationId?: string;
}

export interface DoseSeriesPatch {
  /** Snapshots rewritten in the same transaction as the record (CL-08). */
  title?: string;
  dosageText?: string;
  channels?: readonly string[];
  /** New last local day; `null` = ongoing. Undefined = unchanged. */
  courseEnd?: string | null;
}

const sameStrings = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().every((v, i) => v === [...b].sort()[i]);

interface SeriesSetBuilder {
  sets: string[];
  removes: string[];
  names: Record<string, string>;
  values: Record<string, unknown>;
}

function patchClauses(patch: DoseSeriesPatch, nowIso: string): SeriesSetBuilder {
  const b: SeriesSetBuilder = {
    sets: ['#updatedAt = :now', '#version = #version + :one'],
    removes: [],
    names: { '#updatedAt': 'updatedAt', '#version': 'version' },
    values: { ':now': nowIso, ':one': 1 },
  };
  if (patch.title !== undefined) {
    b.sets.push('#title = :title');
    b.names['#title'] = 'title';
    b.values[':title'] = patch.title;
  }
  if (patch.dosageText !== undefined) {
    b.sets.push('#dosageText = :dosage');
    b.names['#dosageText'] = 'dosageText';
    b.values[':dosage'] = patch.dosageText;
  }
  if (patch.channels !== undefined) {
    b.sets.push('#channels = :channels');
    b.names['#channels'] = 'channels';
    b.values[':channels'] = new Set(patch.channels);
  }
  if (patch.courseEnd !== undefined) {
    b.names['#courseEnd'] = 'courseEnd';
    if (patch.courseEnd === null) b.removes.push('#courseEnd');
    else {
      b.sets.push('#courseEnd = :courseEnd');
      b.values[':courseEnd'] = patch.courseEnd;
    }
  }
  return b;
}

const expression = (b: SeriesSetBuilder, extraRemoves: string[] = []): string => {
  const removes = [...b.removes, ...extraRemoves];
  return `SET ${b.sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`;
};

/** The series as it is after the patch (for the response and the entries). */
function applyPatch(series: PlainItem, patch: DoseSeriesPatch, nowIso: string): PlainItem {
  const out: PlainItem = { ...series, updatedAt: nowIso, version: Number(series.version) + 1 };
  if (patch.title !== undefined) out.title = patch.title;
  if (patch.dosageText !== undefined) out.dosageText = patch.dosageText;
  if (patch.channels !== undefined) out.channels = new Set(patch.channels);
  if (patch.courseEnd === null) delete out.courseEnd;
  else if (patch.courseEnd !== undefined) out.courseEnd = patch.courseEnd;
  return out;
}

export interface UpdateDoseSeriesInput extends DoseCourseContext {
  patch: DoseSeriesPatch;
  /**
   * Re-activate an `ended` series when `courseEnd` moves later (A6). The caller passes false for a stopped course
   * (never re-activated); a cancelled series is never re-activated.
   */
  reactivate?: boolean;
}

/**
 * Course edit on the series (005-D, A5, A6): snapshots, channels and `end`. The `RSER` update is conditioned on
 * `sourceRecordId = :rid` only (never on the series version), plus `currentSeq = :k` when the current dose is deleted
 * (the new end is before it). An `ended` series whose end is extended is re-activated (`#state = :ended AND
 * sourceRecordId = :rid`, next dose put with `attribute_not_exists`). Entries follow the commit.
 */
export async function updateDoseSeries(input: UpdateDoseSeriesInput): Promise<CourseTxResult> {
  const { sub, petId, seriesId, recordId, patch } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const profile = await readPlanningProfile(sub);
  const ridValues = { ':rid': recordId, ':sub': sub };

  return runCourseTx({
    petId,
    seriesId,
    recordItems: input.recordItems ?? [],
    build: (series): CourseBuild => {
      if (series.ownerId !== sub || !isDoseSeries(series)) throw new NotFoundError();
      const after = applyPatch(series, patch, nowIso);
      const b = patchClauses(patch, nowIso);
      const plan = dosePlanOf(after);
      const key = keys.reminderSeries(petId, seriesId);
      const channelsChanged =
        patch.channels !== undefined && !sameStrings(patch.channels, asStrings(series.channels));
      const names = (): Record<string, string> => ({ ...b.names, '#state': 'state' });

      if (series.state === 'cancelled') return { noop: true, after: series };

      if (series.state === 'ended') {
        const extended =
          patch.courseEnd !== undefined &&
          (patch.courseEnd === null ||
            (dosePlanOf(series).courseEnd !== null &&
              patch.courseEnd > dosePlanOf(series).courseEnd!));
        const next =
          input.reactivate === true && extended ? nextDoseSeq(plan, profile.timeZone, now) : null;
        if (next === null) {
          return {
            items: [
              {
                Update: {
                  TableName: mainTableName(),
                  Key: key,
                  UpdateExpression: expression(b),
                  ConditionExpression:
                    '#state = :ended AND sourceRecordId = :rid AND ownerId = :sub',
                  ExpressionAttributeNames: names(),
                  ExpressionAttributeValues: { ...b.values, ...ridValues, ':ended': 'ended' },
                  ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
                },
              },
            ],
            after,
          };
        }
        // Re-activation (A6): state, currentSeq, courseEnd and the sparse GSI1 key come back with the next dose.
        const slot = doseSlotOf(after, next)!;
        const activeAfter: PlainItem = {
          ...after,
          state: 'active',
          currentSeq: next,
          ...gsi1.activeSeries(sub, petId, seriesId),
        };
        const nextOcc = buildDoseOccurrence({ sub, series: activeAfter, seq: next, slot, nowIso });
        const react = patchClauses(patch, nowIso);
        react.sets.push(
          '#state = :active',
          '#currentSeq = :next',
          'GSI1PK = :g1pk',
          'GSI1SK = :g1sk',
        );
        react.names['#currentSeq'] = 'currentSeq';
        return {
          items: [
            {
              Update: {
                TableName: mainTableName(),
                Key: key,
                UpdateExpression: expression(react),
                ConditionExpression: '#state = :ended AND sourceRecordId = :rid AND ownerId = :sub',
                ExpressionAttributeNames: { ...react.names, '#state': 'state' },
                ExpressionAttributeValues: {
                  ...react.values,
                  ...ridValues,
                  ':ended': 'ended',
                  ':active': 'active',
                  ':next': next,
                  ':g1pk': activeSeries(sub, petId, seriesId).GSI1PK,
                  ':g1sk': activeSeries(sub, petId, seriesId).GSI1SK,
                },
                ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
              },
            },
            putOcc(nextOcc),
          ],
          after: activeAfter,
          post: async () => {
            await putEntryIfAbsent(
              buildDoseEntryItem({ sub, series: activeAfter, seq: next, profile, now }),
            );
          },
        };
      }

      // Active series.
      const k = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
      const cut = k !== undefined && patch.courseEnd !== undefined && doseSlotOf(after, k) === null;
      if (cut) {
        const ended = seriesAfterMove(after, null, nowIso);
        ended.version = after.version;
        return {
          items: [
            {
              Update: {
                TableName: mainTableName(),
                Key: key,
                UpdateExpression: expression(
                  { ...b, sets: [...b.sets, '#state = :ended'] },
                  ENDED_SERIES_KEYS.split(', '),
                ),
                ConditionExpression:
                  'sourceRecordId = :rid AND ownerId = :sub AND #state = :active AND currentSeq = :k',
                ExpressionAttributeNames: names(),
                ExpressionAttributeValues: {
                  ...b.values,
                  ...ridValues,
                  ':ended': 'ended',
                  ':active': 'active',
                  ':k': k,
                },
                ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
              },
            },
            deletePendingOcc(refOf(series, k)),
          ],
          after: ended,
          post: async () => {
            await replaceEntries(sub, refOf(series, k), []);
          },
        };
      }
      // M-1: an `end` edit (a stop included) that does not delete the current dose is still conditioned on the chain
      // position: a step committing meanwhile loses the condition and `runCourseTx` re-reads once and rebuilds (A7),
      // so the new end is judged against the dose that is current NOW.
      const guardChain = patch.courseEnd !== undefined && k !== undefined;
      return {
        items: [
          {
            Update: {
              TableName: mainTableName(),
              Key: key,
              UpdateExpression: expression(b),
              ConditionExpression: guardChain
                ? '#sourceRecordId = :rid AND #ownerId = :sub AND #state = :active AND #currentSeq = :k'
                : 'sourceRecordId = :rid AND ownerId = :sub',
              ExpressionAttributeNames: guardChain
                ? {
                    ...b.names,
                    '#sourceRecordId': 'sourceRecordId',
                    '#ownerId': 'ownerId',
                    '#state': 'state',
                    '#currentSeq': 'currentSeq',
                  }
                : b.names,
              ExpressionAttributeValues: guardChain
                ? { ...b.values, ...ridValues, ':active': 'active', ':k': k }
                : { ...b.values, ...ridValues },
              ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
            },
          },
        ],
        after,
        ...(channelsChanged && k !== undefined
          ? {
              post: async () => {
                const item = buildDoseEntryItem({ sub, series: after, seq: k, profile, now });
                await replaceEntries(sub, refOf(series, k), item === null ? [] : [item]);
                // A chain step may have committed between the read and this edit: the entry of the CURRENT dose
                // (built before the edit) must carry the new channels too. Pending entries only (sent ones stay).
                const fresh = await getSeriesItem(petId, seriesId);
                const cur = fresh?.currentSeq;
                if (
                  fresh?.state === 'active' &&
                  fresh.ownerId === sub &&
                  typeof cur === 'number' &&
                  cur !== k
                ) {
                  const entry = buildDoseEntryItem({ sub, series: fresh, seq: cur, profile, now });
                  await replaceEntries(sub, refOf(fresh, cur), entry === null ? [] : [entry]);
                }
              },
            }
          : {}),
      };
    },
  });
}

const activeSeries = (sub: string, petId: string, seriesId: string) =>
  gsi1.activeSeries(sub, petId, seriesId);

/**
 * Stop (005-D): `courseEnd = stoppedOn`; when the current dose is after it the series ends and that dose and its
 * entry are deleted. Never re-activates. Condition `sourceRecordId = :rid` (+ `currentSeq = :k`), no series version.
 */
export function endDoseSeries(
  input: DoseCourseContext & { stoppedOn: string },
): Promise<CourseTxResult> {
  return updateDoseSeries({ ...input, patch: { courseEnd: input.stoppedOn }, reactivate: false });
}

// ---------------------------------------------------------------------------
// Replacement of the schedule or the start (CL-08: only while no dose is recorded)
// ---------------------------------------------------------------------------

export interface ReplaceDoseSeriesInput extends DoseCourseContext {
  schedule: DoseSchedule;
  start: string;
  courseEnd: string | null;
  patch?: Omit<DoseSeriesPatch, 'courseEnd'>;
}

/**
 * New schedule and/or start: the series is rewritten and the current dose replaced by the first dose after
 * `slotFloor(now)` (delete + put, or an update when the seq does not change). Refused 409 `RESOURCE_READ_ONLY`
 * `course_has_recorded_doses` when any dose of the series is stored closed. Condition `sourceRecordId = :rid AND
 * currentSeq = :k` (an `ended` series: `#state = :ended`), never the series version.
 */
export async function replaceDoseSeries(input: ReplaceDoseSeriesInput): Promise<CourseTxResult> {
  const { sub, petId, seriesId, recordId } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const profile = await readPlanningProfile(sub);
  return runCourseTx({
    petId,
    seriesId,
    recordItems: input.recordItems ?? [],
    build: async (series): Promise<CourseBuild> => {
      if (series.ownerId !== sub || !isDoseSeries(series)) throw new NotFoundError();
      if (series.state === 'cancelled') return { noop: true, after: series };
      const stored = await listStoredDoses(petId, seriesId);
      if (stored.some((o) => o.state === 'done' || o.state === 'skipped')) {
        throw new ResourceReadOnlyError({ details: { reason: 'course_has_recorded_doses' } });
      }
      const patch: DoseSeriesPatch = { ...input.patch, courseEnd: input.courseEnd };
      const plan: DosePlan = {
        schedule: input.schedule,
        start: input.start,
        courseEnd: input.courseEnd,
      };
      const k = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
      const next = nextDoseSeq(plan, profile.timeZone, now);
      const b = patchClauses(patch, nowIso);
      b.sets.push('#doseSchedule = :schedule', '#courseStart = :start', '#anchorDate = :start');
      b.names['#doseSchedule'] = 'doseSchedule';
      b.names['#courseStart'] = 'courseStart';
      b.names['#anchorDate'] = 'anchorDate';
      b.values[':schedule'] = input.schedule;
      b.values[':start'] = input.start;
      b.names['#state'] = 'state';

      let after: PlainItem = {
        ...applyPatch(series, patch, nowIso),
        doseSchedule: input.schedule,
        courseStart: input.start,
        anchorDate: input.start,
      };
      const items: TransactItems = [];
      let condition: string;
      const values: Record<string, unknown> = { ...b.values, ':rid': recordId, ':sub': sub };
      const removes: string[] = [];
      if (next === null) {
        b.sets.push('#state = :ended');
        values[':ended'] = 'ended';
        removes.push(...ENDED_SERIES_KEYS.split(', '));
        after = seriesAfterMove(after, null, nowIso);
        after.version = Number(series.version) + 1;
      } else {
        b.sets.push('#currentSeq = :next', '#state = :active');
        b.names['#currentSeq'] = 'currentSeq';
        values[':next'] = next;
        values[':active'] = 'active';
        if (series.state === 'ended') {
          b.sets.push('GSI1PK = :g1pk', 'GSI1SK = :g1sk');
          values[':g1pk'] = activeSeries(sub, petId, seriesId).GSI1PK;
          values[':g1sk'] = activeSeries(sub, petId, seriesId).GSI1SK;
          after = { ...after, ...activeSeries(sub, petId, seriesId) };
        }
        after = { ...after, state: 'active', currentSeq: next };
      }
      if (series.state === 'ended') {
        condition = '#state = :ended AND sourceRecordId = :rid AND ownerId = :sub';
        values[':ended'] = 'ended';
      } else {
        condition = 'sourceRecordId = :rid AND ownerId = :sub AND #state = :activeNow';
        values[':activeNow'] = 'active';
        if (k !== undefined) {
          condition += ' AND currentSeq = :k';
          values[':k'] = k;
        }
      }
      items.push({
        Update: {
          TableName: mainTableName(),
          Key: keys.reminderSeries(petId, seriesId),
          UpdateExpression: expression(b, removes),
          ConditionExpression: condition,
          ExpressionAttributeNames: b.names,
          ExpressionAttributeValues: values,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      });

      const nextSlot = next === null ? null : doseSlotOf(after, next);
      const nextOcc =
        next === null || nextSlot === null
          ? null
          : buildDoseOccurrence({ sub, series: after, seq: next, slot: nextSlot, nowIso });
      const currentStored = k !== undefined && series.state === 'active';
      if (currentStored && nextOcc !== null && next === k) {
        const oldRef = refOf(series, k);
        items.push({
          Update: {
            TableName: mainTableName(),
            Key: keys.reminderOccurrence(oldRef),
            UpdateExpression:
              'SET #dueDate = :dd, #dueTime = :dt, #title = :title, LSI1SK = :lsi, GSI1SK = :agenda, ' +
              '#updatedAt = :now, #version = #version + :one',
            ConditionExpression: '#state = :pending',
            ExpressionAttributeNames: {
              '#dueDate': 'dueDate',
              '#dueTime': 'dueTime',
              '#title': 'title',
              '#updatedAt': 'updatedAt',
              '#version': 'version',
              '#state': 'state',
            },
            ExpressionAttributeValues: {
              ':dd': nextOcc.dueDate,
              ':dt': nextOcc.dueTime,
              ':title': nextOcc.title,
              ':lsi': nextOcc.LSI1SK,
              ':agenda': nextOcc.GSI1SK,
              ':now': nowIso,
              ':one': 1,
              ':pending': 'pending',
            },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        });
      } else {
        if (currentStored) items.push(deletePendingOcc(refOf(series, k)));
        if (nextOcc !== null) items.push(putOcc(nextOcc));
      }
      return {
        items,
        after,
        post: async () => {
          if (k !== undefined && k !== next) await replaceEntries(sub, refOf(series, k), []);
          if (next !== null) {
            const entry = buildDoseEntryItem({ sub, series: after, seq: next, profile, now });
            await replaceEntries(sub, refOf(series, next), entry === null ? [] : [entry]);
          }
        },
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Re-seed (005-L, A6)
// ---------------------------------------------------------------------------

export interface ReseedDoseChainInput {
  sub: string;
  petId: string;
  seriesId: string;
  now?: Date;
  /** An already read series (saves a GetItem). */
  series?: PlainItem;
  /** An already read planning profile (saves a GetItem). */
  profile?: PlanningProfile;
  /**
   * Also write back a missing current occurrence or entry when the current dose is still ahead (course writes, repair).
   * Default false: a dose mark only checks staleness (no read, no write).
   */
  healCurrent?: boolean;
  correlationId?: string;
}

export type ReseedOutcome =
  /** The current dose is still ahead: only a missing occurrence or entry was healed. */
  | 'current'
  /** The chain was stale: moved to the first dose after now. */
  | 'reseeded'
  /** No dose is left: the series ended. */
  | 'ended'
  /** `ended`, nothing to do (re-activation is `updateDoseSeries`). */
  | 'inactive'
  /** A concurrent step moved the chain first. */
  | 'superseded';

/**
 * Heals a chain whose current dose lies before the current slot (the sender missed it, or a step failed): same
 * transaction as 005-J with `k = currentSeq`. A dose still ahead only gets its missing occurrence and entry back.
 * Called by every course write and dose mark. An `ended` or `cancelled` series is left alone: extending `end` of an
 * ended series re-activates it through `updateDoseSeries({ patch: { courseEnd }, reactivate: true })`.
 */
export async function reseedDoseChain(input: ReseedDoseChainInput): Promise<ReseedOutcome> {
  const { sub, petId, seriesId } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const series = input.series ?? (await getSeriesItem(petId, seriesId));
  if (series?.ownerId !== sub || !isDoseSeries(series)) throw new NotFoundError();
  if (series.state !== 'active' || typeof series.currentSeq !== 'number') return 'inactive';
  const k = series.currentSeq;
  const profile = input.profile ?? (await readPlanningProfile(sub));
  const plan = dosePlanOf(series);
  const slotK = doseSlotOf(series, k);
  const stale =
    slotK === null ||
    doseSendSlot(plan.schedule, plan.start, k, profile.timeZone) <= slotFloor(now);

  if (!stale && input.healCurrent !== true) return 'current';
  if (!stale) {
    const stored = await getOccurrenceItem(refOf(series, k));
    if (stored === undefined) {
      try {
        await getDocClient().send(
          new PutCommand({
            TableName: mainTableName(),
            Item: buildDoseOccurrence({ sub, series, seq: k, slot: slotK, nowIso }),
            ConditionExpression: 'attribute_not_exists(PK)',
          }),
        );
      } catch (err) {
        if (!isConditionFailed(err)) throw err;
      }
    }
    if (stored === undefined || stored.state === 'pending') {
      await putEntryIfAbsent(buildDoseEntryItem({ sub, series, seq: k, profile, now }));
    }
    return 'current';
  }

  const nextSeq = nextDoseSeq(plan, profile.timeZone, now, k + 1);
  const slot = nextSeq === null ? null : doseSlotOf(series, nextSeq);
  const nextOcc =
    nextSeq === null || slot === null
      ? null
      : buildDoseOccurrence({ sub, series, seq: nextSeq, slot, nowIso });
  const moved = await moveChain({ sub, series, k, nextSeq, nextOcc, nowIso });
  if (moved === 'lost') return 'superseded';
  if (nextSeq !== null) {
    await putEntryIfAbsent(
      buildDoseEntryItem({
        sub,
        series: seriesAfterMove(series, nextSeq, nowIso),
        seq: nextSeq,
        profile,
        now,
      }),
    );
  }
  logger.info('dose chain reseeded', {
    event: 'DoseChainReseeded',
    correlationId: input.correlationId,
    petId,
    seriesId,
    seq: k,
    outcome: nextSeq === null ? 'ended' : 'reseeded',
  });
  return nextSeq === null ? 'ended' : 'reseeded';
}

// ---------------------------------------------------------------------------
// Marking: the past dose (005-H) and the current dose (005-I)
// ---------------------------------------------------------------------------

export type DoseMode = 'done' | 'skip';

export type MarkResult =
  | { status: 'created' | 'replay'; occurrence: PlainItem }
  /** Another key (or a skip) already recorded this dose: 409 `VERSION_CONFLICT` with the stored dose. */
  | { status: 'conflict'; occurrence: PlainItem };

export interface MarkPastDoseInput {
  sub: string;
  /** The series as read by the caller (strongly consistent). */
  series: PlainItem;
  seq: number;
  mode: DoseMode;
  /** Hashed `Idempotency-Key` (`doneKeyHash`) for `done`. */
  doneKey?: string;
  /** Skip reason (never logged). */
  reason?: string;
  /** Owner's local date: `completedOn`. */
  today: string;
  now?: Date;
  correlationId?: string;
}

const closedFields = (
  mode: DoseMode,
  today: string,
  nowIso: string,
  doneKey: string | undefined,
  reason: string | undefined,
): Record<string, unknown> => ({
  completedOn: today,
  completedAt: nowIso,
  closedAt: nowIso,
  ...(mode === 'done' && doneKey !== undefined ? { doneKey } : {}),
  ...(mode === 'skip' && reason !== undefined && reason !== '' ? { skipReason: reason } : {}),
});

/**
 * Marks a dose before the current one: `TransactWriteItems` [META check, Put OCC `done` | `skipped`
 * (`attribute_not_exists`)]. The caller has classified the dose `past` (`classifyDose`). A stored dose with the same
 * `doneKey` is a replay; any other stored dose is a `conflict`.
 */
export async function markPastDose(input: MarkPastDoseInput): Promise<MarkResult> {
  const { sub, series, seq, mode } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const petId = String(series.petId);
  const slot = doseSlotOf(series, seq);
  if (slot === null) throw new NotFoundError();
  const state = mode === 'done' ? 'done' : 'skipped';
  const item = buildOccurrenceItem({
    sub,
    ref: refOf(series, seq),
    title: String(series.title),
    category: MEDICATION,
    dueDate: slot.dueDate,
    dueTime: slot.dueTime,
    state,
    now: nowIso,
    extra: closedFields(mode, input.today, nowIso, input.doneKey, input.reason),
  });
  try {
    await transact([metaCheck(sub, petId), putOcc(item)]);
  } catch (err) {
    const [metaReason, occReason] = cancellationReasons(err);
    if (failed(occReason)) {
      const stored = occReason?.item ?? (await getOccurrenceItem(refOf(series, seq)));
      if (stored === undefined) throw err;
      if (stored.ownerId !== sub) throw new NotFoundError();
      const same =
        mode === 'done' &&
        stored.state === 'done' &&
        input.doneKey !== undefined &&
        stored.doneKey === input.doneKey;
      return { status: same ? 'replay' : 'conflict', occurrence: stored };
    }
    if (failed(metaReason)) failMeta(sub, metaReason?.item);
    throw err;
  }
  logger.info('past dose recorded', {
    event: 'DoseMarked',
    correlationId: input.correlationId,
    petId,
    seriesId: seriesIdOf(series),
    seq,
    mode,
    path: 'past',
  });
  return { status: 'created', occurrence: item };
}

export interface CloseCurrentDoseInput {
  sub: string;
  series: PlainItem;
  /** The stored pending current dose. */
  occurrence: PlainItem;
  mode: DoseMode;
  doneKey?: string;
  reason?: string;
  today: string;
  now?: Date;
  profile: PlanningProfile;
  correlationId?: string;
}

export type CloseCurrentResult =
  | {
      status: 'closed';
      occurrence: PlainItem;
      series: PlainItem;
      next: PlainItem | null;
    }
  | { status: 'replay'; occurrence: PlainItem }
  /** The occurrence or the series moved (the chain, a course edit, another device): re-read and re-dispatch (A7). */
  | { status: 'lost'; occurrence: PlainItem | undefined };

/**
 * Done or skip of the CURRENT dose (005-I): closes it (`completedOn` = today, `completedAt` = now), moves the chain to
 * the next dose (the first seq > k whose send slot is after `slotFloor(now)`, A4; the series ends when there is none)
 * and puts it, in one transaction; then rewrites the entries (k's pending entry goes, the next dose gets its one).
 * Conditions: OCC `#state = :pending AND #version = :v`, RSER `#version = :sv AND currentSeq = :k` (a lost one answers
 * `lost`, the caller re-reads once and re-dispatches).
 */
export async function closeCurrentDose(input: CloseCurrentDoseInput): Promise<CloseCurrentResult> {
  const { sub, series, occurrence, mode, profile } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const k = Number(occurrence.seq);
  const petId = String(series.petId);
  const version = Number(occurrence.version);
  const seriesVersion = Number(series.version);
  const nextSeq = nextDoseSeq(dosePlanOf(series), profile.timeZone, now, k + 1);
  const slot = nextSeq === null ? null : doseSlotOf(series, nextSeq);
  const nextOcc =
    nextSeq === null || slot === null
      ? null
      : buildDoseOccurrence({ sub, series, seq: nextSeq, slot, nowIso });
  const state = mode === 'done' ? 'done' : 'skipped';
  const extra = closedFields(mode, input.today, nowIso, input.doneKey, input.reason);
  const agenda = gsi1.agenda(
    sub,
    state,
    String(occurrence.dueDate),
    String(occurrence.dueTime),
    refOf(series, k),
  ).GSI1SK;
  const closed: PlainItem = {
    ...occurrence,
    ...extra,
    state,
    GSI1SK: agenda,
    updatedAt: nowIso,
    version: version + 1,
  };
  const occSets = [
    '#state = :to',
    '#completedOn = :co',
    '#completedAt = :now',
    '#closedAt = :now',
    '#updatedAt = :now',
    'GSI1SK = :agenda',
    '#version = :nv',
    ...(extra.doneKey === undefined ? [] : ['#doneKey = :dk']),
    ...(extra.skipReason === undefined ? [] : ['#skipReason = :sr']),
  ];

  let variant: 'put' | 'check' = 'put';
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const items: TransactItems = [
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.reminderOccurrence(refOf(series, k)),
          UpdateExpression: `SET ${occSets.join(', ')}`,
          ConditionExpression: '#state = :pending AND #version = :v',
          ExpressionAttributeNames: {
            '#state': 'state',
            '#version': 'version',
            '#completedOn': 'completedOn',
            '#completedAt': 'completedAt',
            '#closedAt': 'closedAt',
            '#updatedAt': 'updatedAt',
            ...(extra.doneKey === undefined ? {} : { '#doneKey': 'doneKey' }),
            ...(extra.skipReason === undefined ? {} : { '#skipReason': 'skipReason' }),
          },
          ExpressionAttributeValues: {
            ':pending': 'pending',
            ':to': state,
            ':co': input.today,
            ':now': nowIso,
            ':agenda': agenda,
            ':nv': version + 1,
            ':v': version,
            ...(extra.doneKey === undefined ? {} : { ':dk': extra.doneKey }),
            ...(extra.skipReason === undefined ? {} : { ':sr': extra.skipReason }),
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.reminderSeries(petId, seriesIdOf(series)),
          UpdateExpression:
            nextSeq === null
              ? `SET #state = :ended, #updatedAt = :now, #version = :snv REMOVE ${ENDED_SERIES_KEYS}`
              : 'SET currentSeq = :cs, #updatedAt = :now, #version = :snv',
          ConditionExpression: '#version = :sv AND ownerId = :sub AND currentSeq = :k',
          ExpressionAttributeNames:
            nextSeq === null
              ? { '#state': 'state', '#version': 'version', '#updatedAt': 'updatedAt' }
              : { '#version': 'version', '#updatedAt': 'updatedAt' },
          ExpressionAttributeValues: {
            ':now': nowIso,
            ':snv': seriesVersion + 1,
            ':sv': seriesVersion,
            ':sub': sub,
            ':k': k,
            ...(nextSeq === null ? { ':ended': 'ended' } : { ':cs': nextSeq }),
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      metaCheck(sub, petId),
    ];
    if (nextOcc !== null && nextSeq !== null) {
      items.push(variant === 'put' ? putOcc(nextOcc) : checkPendingOcc(refOf(series, nextSeq)));
    }
    try {
      await transact(items);
    } catch (err) {
      const [o, s, m, n] = cancellationReasons(err);
      if (failed(o)) {
        const cur = o?.item;
        if (cur?.state === 'done' && mode === 'done' && cur.doneKey === input.doneKey) {
          return { status: 'replay', occurrence: cur };
        }
        return { status: 'lost', occurrence: cur };
      }
      if (failed(s)) return { status: 'lost', occurrence: undefined };
      if (failed(m)) failMeta(sub, m?.item);
      if (failed(n) && nextSeq !== null && variant === 'put') {
        const existing = n?.item ?? (await getOccurrenceItem(refOf(series, nextSeq)));
        if (existing?.state === 'pending') {
          variant = 'check';
          continue;
        }
      }
      throw err;
    }
    const seriesAfter = seriesAfterMove(series, nextSeq, nowIso);
    seriesAfter.version = seriesVersion + 1;
    await replaceEntries(sub, refOf(series, k), []);
    if (nextSeq !== null && nextOcc !== null) {
      const entry = buildDoseEntryItem({ sub, series: seriesAfter, seq: nextSeq, profile, now });
      await replaceEntries(sub, refOf(series, nextSeq), entry === null ? [] : [entry]);
    }
    logger.info('current dose recorded', {
      event: 'DoseMarked',
      correlationId: input.correlationId,
      petId,
      seriesId: seriesIdOf(series),
      seq: k,
      mode,
      path: 'current',
      ended: nextSeq === null,
    });
    return { status: 'closed', occurrence: closed, series: seriesAfter, next: nextOcc };
  }
  throw new Error('current dose close did not settle');
}

// ---------------------------------------------------------------------------
// Listing (AP-15)
// ---------------------------------------------------------------------------

/** Every stored dose of a series (strongly consistent), whatever its state. */
export async function listStoredDoses(petId: string, seriesId: string): Promise<PlainItem[]> {
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':prefix': `OCC#${seriesId}#` },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new Error('too many stored doses');
}

/** Display state of a dose (CL-09). */
export function doseDisplayState(
  stored: PlainItem | undefined,
  dueDate: string,
  today: string,
  seriesState: unknown,
): Dose['state'] {
  if (stored?.state === 'done') return 'given';
  if (stored?.state === 'skipped') return 'skipped';
  if (stored?.state === 'cancelled' || seriesState === 'cancelled') return 'cancelled';
  if (dueDate < today) return 'not_recorded';
  return dueDate === today ? 'due' : 'upcoming';
}

export interface ListDosesInput {
  sub: string;
  petId: string;
  seriesId: string;
  from: string;
  to: string;
  now?: Date;
  zone?: string;
}

/**
 * Doses of a course in `[from, to]` (at most 92 days, validated by the route schema): `GetItem RSER` (SC), `Query
 * LSI1` with `ConsistentRead` (stored doses of the series in the range; the list is re-read right after a mark),
 * `expandDoses` for the rest. A stored dose replaces its projected twin. Ownership is checked on the series.
 */
export async function listDoses(
  input: ListDosesInput,
): Promise<{ today: string; series: PlainItem; items: Dose[] }> {
  const { sub, petId, seriesId, from, to } = input;
  const series = await getSeriesItem(petId, seriesId);
  if (series?.ownerId !== sub || !isDoseSeries(series)) throw new NotFoundError();
  const zone = input.zone ?? (await readPlanningProfile(sub)).timeZone;
  const today = todayInZone(zone, input.now ?? new Date());
  const plan = dosePlanOf(series);

  const stored = new Map<number, PlainItem>();
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI1,
        KeyConditionExpression: 'PK = :pk AND LSI1SK BETWEEN :lo AND :hi',
        FilterExpression: '#seriesId = :sid',
        ExpressionAttributeNames: { '#seriesId': 'seriesId' },
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':lo': `OCC#${from}`,
          ':hi': `OCC#${to}~`,
          ':sid': seriesId,
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const o of out.Items ?? []) stored.set(Number(o.seq), o);
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) break;
  }

  const projected = expandDoses(
    plan.schedule,
    plan.start,
    plan.courseEnd,
    from,
    to,
    RECORD_LIMITS.dosesMaxItems,
  );
  const bySeq = new Map<number, DoseSlot>(
    projected.map((d) => [d.seq, { dueDate: d.dueDate, dueTime: d.dueTime }]),
  );
  for (const [seq, o] of stored) {
    bySeq.set(seq, { dueDate: String(o.dueDate), dueTime: String(o.dueTime) });
  }
  const currentSeq = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
  const items: Dose[] = [...bySeq.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, RECORD_LIMITS.dosesMaxItems)
    .map(([seq, slot]) => {
      const occ = stored.get(seq);
      const dose: Dose = {
        occurrenceId: encodeOccurrenceRef(refOf(series, seq)),
        seq,
        dueDate: slot.dueDate,
        dueTime: slot.dueTime,
        state: doseDisplayState(occ, slot.dueDate, today, series.state),
        projected: occ === undefined,
        version: occ === undefined ? 0 : Number(occ.version),
        ...(currentSeq === seq ? { current: true } : {}),
      };
      if (typeof occ?.completedAt === 'string') dose.completedAt = occ.completedAt;
      if (typeof occ?.skipReason === 'string' && occ.skipReason !== '')
        dose.skipReason = occ.skipReason;
      return dose;
    });
  return { today, series, items };
}
