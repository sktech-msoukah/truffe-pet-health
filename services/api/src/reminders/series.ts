// Reminder series (CL-01, CL-02, CL-11, CL-13; data-model sections 2.1, 3, 4) [US-033] [US-035] [FR-090] [FR-091]
// [FR-097] [FR-099] [NFR-034].
// Domain functions, called by the routes (T015) and by the other slices:
//   createSeries           transaction 004-A + entries; deterministic id; replay -> 200. Internal API of 005, 007, 010
//   listSeries, getSeries  AP-16, series detail with the current occurrence and the history
//   cancelSeries           004-F, If-Match; safe to re-run (a cancelled series re-runs the occurrence and entry steps)
//   cancelSeriesForPet     004-H, the FR-099 listener (pet archived): `cancelSeriesForPet(sub, petId)`
//   deleteSeries           004-G, bounded BatchWrite loop, `RSER` deleted LAST so a retried DELETE still finds it
// Condition failures are read only through platform/ddb-errors.ts. No Scan. Logs: ids and counts, never titles,
// notes, pet names or reasons.
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type {
  OccurrenceView,
  ReminderCreate,
  ReminderSeriesView,
} from '@truffe-pet-health/shared/api/reminders';
import { REMINDER_FIELD_LIMITS, dueDateWindow } from '@truffe-pet-health/shared/reminders/limits';
import {
  MAIN_INDEX,
  GSI1_PREFIX,
  gsi1,
  keys,
  lsi1,
  padSeq,
  type OccurrenceRef,
  type OccurrenceState,
} from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { isConditionFailed, transact } from '../pets/common.ts';
import {
  cancellationReasons,
  conditionFailedItem,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  ConflictError,
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import {
  batchWrite,
  buildEntryItems,
  cancelEntries,
  replaceEntries,
  readPlanningProfile,
  writeEntries,
  type OccurrenceEntryInput,
  type PlanningProfile,
} from '../notifications/materialise.ts';
import type { PlanSeriesKind } from '@truffe-pet-health/shared/time/index';
import { asArray, isManagedSeries, seriesIdOf, toOccurrenceView, toSeriesView } from './view.ts';

/** CL-09: at most this many pending overrides per series (the split transaction always fits in 100 items). */
export const OVERRIDE_CAP = 50;
const MAX_QUERY_PAGES = 10;
const MAX_PETS = 100;

export interface SeriesDetailResult {
  series: ReminderSeriesView;
  current: OccurrenceView | null;
  history: OccurrenceView[];
}

// ---------------------------------------------------------------------------
// Item builders (shared with occurrences.ts)
// ---------------------------------------------------------------------------

export interface OccurrenceFields {
  sub: string;
  ref: OccurrenceRef;
  title: string;
  category: string;
  dueDate: string;
  dueTime?: string | undefined;
  state?: OccurrenceState;
  now: string;
  extra?: Record<string, unknown>;
}

/** A stored occurrence with its LSI1 and GSI1 (agenda) keys. */
export function buildOccurrenceItem(f: OccurrenceFields): PlainItem {
  const state = f.state ?? 'pending';
  return {
    ...keys.reminderOccurrence(f.ref),
    ...lsi1.occurrenceByDue(f.dueDate, f.ref),
    ...gsi1.agenda(f.sub, state, f.dueDate, f.dueTime, f.ref),
    entityType: 'ReminderOccurrence',
    ownerId: f.sub,
    petId: f.ref.petId,
    seriesId: f.ref.seriesId,
    seq: f.ref.seq,
    title: f.title,
    category: f.category,
    dueDate: f.dueDate,
    ...(f.dueTime === undefined ? {} : { dueTime: f.dueTime }),
    state,
    createdAt: f.now,
    updatedAt: f.now,
    version: 1,
    ...f.extra,
  };
}

export interface SeriesFields {
  sub: string;
  petId: string;
  seriesId: string;
  kind: string;
  title: string;
  category: string;
  anchorDate: string;
  dueTime?: string | undefined;
  recurrence: unknown;
  repeatFrom: string;
  leadDays: readonly number[];
  channels: readonly string[];
  notes?: string | undefined;
  sourceRecordId?: string | undefined;
  sourceTripId?: string | undefined;
  /** `record`: the series belongs to a health record (dose, appointment): 004 routes answer `managed_by_record`. */
  managedBy?: 'record' | undefined;
  splitFrom?: { seriesId: string; seq: number } | undefined;
  now: string;
}

/** A new active series: `currentSeq = anchorSeq = 1`, sparse GSI1 key present. */
export function buildSeriesItem(f: SeriesFields): PlainItem {
  return {
    ...keys.reminderSeries(f.petId, f.seriesId),
    ...gsi1.activeSeries(f.sub, f.petId, f.seriesId),
    entityType: 'ReminderSeries',
    ownerId: f.sub,
    petId: f.petId,
    kind: f.kind,
    title: f.title,
    category: f.category,
    anchorDate: f.anchorDate,
    anchorSeq: 1,
    ...(f.dueTime === undefined ? {} : { dueTime: f.dueTime }),
    recurrence: f.recurrence,
    repeatFrom: f.repeatFrom,
    leadDays: [...f.leadDays].sort((a, b) => b - a),
    channels: new Set(f.channels),
    ...(f.notes === undefined ? {} : { notes: f.notes }),
    ...(f.sourceRecordId === undefined ? {} : { sourceRecordId: f.sourceRecordId }),
    ...(f.sourceTripId === undefined ? {} : { sourceTripId: f.sourceTripId }),
    ...(f.managedBy === undefined ? {} : { managedBy: f.managedBy }),
    currentSeq: 1,
    state: 'active',
    ...(f.splitFrom === undefined ? {} : { splitFrom: f.splitFrom }),
    createdAt: f.now,
    updatedAt: f.now,
    version: 1,
  };
}

/** Validates a due date against the window of CL-02 in the owner's zone (issue `out_of_range`). */
export function assertDueDateInWindow(dueDate: string, today: string, path: string[]): void {
  const { min, max } = dueDateWindow(today);
  if (dueDate < min || dueDate > max) throw validationFailed([{ path, code: 'out_of_range' }]);
}

/** 005 CL-09, CL-10: record-managed series (dose, appointment) answer 409 `managed_by_record` to the 004 routes. */
export function assertNotManaged(series: PlainItem, internal: boolean | undefined): void {
  if (internal !== true && isManagedSeries(series)) {
    throw new ResourceReadOnlyError({ details: { reason: 'managed_by_record' } });
  }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getSeriesItem(
  petId: string,
  seriesId: string,
): Promise<PlainItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.reminderSeries(petId, seriesId),
      ConsistentRead: true,
    }),
  );
  return out.Item;
}

export async function getOccurrenceItem(ref: OccurrenceRef): Promise<PlainItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.reminderOccurrence(ref),
      ConsistentRead: true,
    }),
  );
  return out.Item;
}

/** Every occurrence item of a series, newest seq first (a series stores few: the current one, history, overrides). */
export async function listOccurrenceItems(petId: string, seriesId: string): Promise<PlainItem[]> {
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':prefix': `OCC#${seriesId}#`,
        },
        ScanIndexForward: false,
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new ServiceUnavailableError();
}

/** The user's non-deleting pet ids (GSI1 `PET#`, eventually consistent, at most 20 pets). */
async function ownerPetIds(sub: string): Promise<string[]> {
  const ids: string[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :prefix)',
        ProjectionExpression: 'GSI1SK',
        ExpressionAttributeValues: {
          ':pk': keys.userProfile(sub).PK,
          ':prefix': GSI1_PREFIX.pet,
        },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) {
      const [, status, petId] = String(item.GSI1SK).split('#');
      if (status !== 'deleting' && petId !== undefined) ids.push(petId);
    }
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return ids.slice(0, MAX_PETS);
  }
  throw new ServiceUnavailableError();
}

/**
 * The series `seriesId` of the user, whatever its state. A series route carries only the series id, so the owner's
 * pets are asked through one `BatchGetItem` (`ConsistentRead`) of the `RSER` key in each. A missing series, a
 * foreign one or one of a deleting pet is `NotFoundError` (no oracle).
 */
export async function findOwnedSeries(sub: string, seriesId: string): Promise<PlainItem> {
  const petIds = await ownerPetIds(sub);
  for (let i = 0; i < petIds.length; i += 100) {
    let pending: Record<string, unknown>[] = petIds
      .slice(i, i + 100)
      .map((petId) => ({ ...keys.reminderSeries(petId, seriesId) }));
    for (let attempt = 0; pending.length > 0; attempt += 1) {
      if (attempt >= 3) throw new ServiceUnavailableError();
      const out = await getDocClient().send(
        new BatchGetCommand({
          RequestItems: { [mainTableName()]: { Keys: pending, ConsistentRead: true } },
        }),
      );
      const found = (out.Responses?.[mainTableName()] ?? []).find(
        (item) => item.ownerId === sub && item.entityType === 'ReminderSeries',
      );
      if (found !== undefined) return found;
      pending = (out.UnprocessedKeys?.[mainTableName()]?.Keys ?? []) as Record<string, unknown>[];
    }
  }
  throw new NotFoundError();
}

/** Series with its current occurrence and its closed history (newest first, at most 50). */
export async function buildSeriesDetail(
  series: PlainItem,
  today: string,
): Promise<SeriesDetailResult> {
  const occurrences = await listOccurrenceItems(String(series.petId), seriesIdOf(series));
  const currentSeq = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
  const current =
    occurrences.find((o) => o.seq === currentSeq && o.state === 'pending') ?? undefined;
  const history = occurrences
    .filter((o) => o.state !== 'pending')
    .slice(0, REMINDER_FIELD_LIMITS.seriesHistoryMax)
    .map((o) => toOccurrenceView(o, today, series));
  return {
    series: toSeriesView(series),
    current: current === undefined ? null : toOccurrenceView(current, today, series),
    history,
  };
}

// ---------------------------------------------------------------------------
// Entries of an occurrence (shared with occurrences.ts)
// ---------------------------------------------------------------------------

/**
 * Rewrites the entries of one occurrence from its stored state: planned only for the current pending occurrence of
 * an active series, otherwise the pending entries are deleted. Idempotent (deterministic keys).
 */
export async function syncOccurrenceEntries(
  sub: string,
  series: PlainItem,
  occurrence: PlainItem,
  profile: PlanningProfile,
  now: Date,
): Promise<void> {
  const ref = {
    petId: String(occurrence.petId),
    seriesId: String(occurrence.seriesId),
    seq: Number(occurrence.seq),
  };
  const planned =
    series.state === 'active' &&
    occurrence.state === 'pending' &&
    series.currentSeq === occurrence.seq;
  const entryInput: OccurrenceEntryInput & { seriesKind?: PlanSeriesKind } = {
    sub,
    ...ref,
    occurrence: {
      dueDate: String(occurrence.dueDate),
      dueTime: typeof occurrence.dueTime === 'string' ? occurrence.dueTime : null,
      snoozedUntil: typeof occurrence.snoozedUntil === 'string' ? occurrence.snoozedUntil : null,
    },
    leadDays: asArray<number>(series.leadDays),
    channels: asArray(series.channels),
    profile,
    now,
    // Appointments plan no follow-ups (CL-10); `buildEntryItems` forwards the kind to `planEntries` (T013).
    ...(series.kind === 'appointment' ? { seriesKind: 'appointment' as const } : {}),
  };
  const items = planned ? buildEntryItems(entryInput) : [];
  await replaceEntries(sub, ref, items);
}

// ---------------------------------------------------------------------------
// Create (004-A)
// ---------------------------------------------------------------------------

export interface CreateSeriesInput {
  sub: string;
  /** `Idempotency-Key` (the route's header; 007 passes `importId#proposalId`). Never logged. */
  idempotencyKey: string;
  /** Parsed `ReminderCreate` (`petId` included). */
  body: ReminderCreate;
  /** `reminder` (default); 005 adds `appointment` (dose series come from `createDoseSeries`). */
  kind?: string;
  sourceTripId?: string;
  now?: Date;
  correlationId?: string;
}

export interface CreateSeriesResult extends SeriesDetailResult {
  seriesId: string;
  /** True when the same key had already created this series (answer 200 + `Idempotent-Replay: true`). */
  replay: boolean;
}

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * Creates a reminder series with its first occurrence (`seq` 1) and its entries. The id is
 * `idFromKey(sub, 'reminder', key)`: a retry hits `attribute_not_exists(PK)` and answers the existing series
 * (replay), even after the pet was archived (the replay reason wins, 003 F-10). The entries are written after the
 * commit, and a replay rewrites them, so a crash between the two heals on the client's retry.
 */
export async function createSeries(input: CreateSeriesInput): Promise<CreateSeriesResult> {
  const { sub, body } = input;
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const petId = body.petId;
  const pet = await loadOwnedPet(sub, petId);
  const seriesId = idFromKey(sub, 'reminder', input.idempotencyKey);
  const profile = await readPlanningProfile(sub);
  const today = todayInZone(profile.timeZone, now);

  const replayOf = async (existing: PlainItem): Promise<CreateSeriesResult> => {
    if (existing.ownerId !== sub) throw new NotFoundError();
    // Re-read: the series may have moved on since the first answer (done, snooze, cancel).
    const series = (await getSeriesItem(petId, seriesId)) ?? existing;
    const detail = await buildSeriesDetail(series, today);
    const currentSeq = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
    const currentItem =
      currentSeq === undefined
        ? undefined
        : await getOccurrenceItem({ petId, seriesId, seq: currentSeq });
    if (currentItem !== undefined) {
      await syncOccurrenceEntries(sub, series, currentItem, profile, now);
    }
    return { ...detail, seriesId, replay: true };
  };

  if (pet.status !== 'active') {
    const existing = await getSeriesItem(petId, seriesId);
    if (existing !== undefined) return replayOf(existing);
    throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
  }

  assertDueDateInWindow(body.dueDate, today, ['body', 'dueDate']);

  const series = buildSeriesItem({
    sub,
    petId,
    seriesId,
    kind: input.kind ?? 'reminder',
    ...(input.kind === 'appointment' ? { managedBy: 'record' as const } : {}),
    title: body.title,
    category: body.category,
    anchorDate: body.dueDate,
    dueTime: body.dueTime,
    recurrence: body.recurrence,
    repeatFrom: body.repeatFrom,
    leadDays: body.leadDays,
    channels: body.channels,
    notes: body.notes,
    sourceRecordId: body.sourceRecordId,
    sourceTripId: input.sourceTripId,
    now: nowIso,
  });
  const occurrence = buildOccurrenceItem({
    sub,
    ref: { petId, seriesId, seq: 1 },
    title: body.title,
    category: body.category,
    dueDate: body.dueDate,
    dueTime: body.dueTime,
    now: nowIso,
  });

  try {
    await transact([
      {
        ConditionCheck: {
          TableName: mainTableName(),
          Key: keys.pet(petId),
          ConditionExpression: 'ownerId = :sub AND #status = :active',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Put: {
          TableName: mainTableName(),
          Item: series,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Put: {
          TableName: mainTableName(),
          Item: occurrence,
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ]);
  } catch (err) {
    const [metaReason, seriesReason] = cancellationReasons(err);
    // The replay reason wins over every other one (data-model section 4).
    if (seriesReason?.code === 'ConditionalCheckFailed' && seriesReason.item !== undefined) {
      return replayOf(seriesReason.item);
    }
    if (metaReason?.code === 'ConditionalCheckFailed') {
      const meta = metaReason.item;
      if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
      throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
    }
    throw err;
  }

  const entryInput: OccurrenceEntryInput & { seriesKind?: PlanSeriesKind } = {
    sub,
    petId,
    seriesId,
    seq: 1,
    occurrence: { dueDate: body.dueDate, dueTime: body.dueTime ?? null },
    leadDays: body.leadDays,
    channels: body.channels,
    profile,
    now,
    ...(input.kind === 'appointment' ? { seriesKind: 'appointment' as const } : {}),
  };
  await writeEntries(buildEntryItems(entryInput));
  logger.info('reminder series created', {
    event: 'ReminderSeriesCreated',
    correlationId: input.correlationId,
    petId,
    seriesId,
  });
  return {
    seriesId,
    replay: false,
    series: toSeriesView(series),
    current: toOccurrenceView(occurrence, today, series),
    history: [],
  };
}

// ---------------------------------------------------------------------------
// List and get (AP-16)
// ---------------------------------------------------------------------------

export type ListState = 'active' | 'ended' | 'cancelled' | 'all';

export async function querySeriesOfPet(petId: string): Promise<PlainItem[]> {
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':prefix': 'RSER#' },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new ServiceUnavailableError();
}

async function queryActiveSeriesOfUser(sub: string): Promise<PlainItem[]> {
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: 'GSI1PK = :pk AND begins_with(GSI1SK, :prefix)',
        ExpressionAttributeValues: {
          ':pk': keys.userProfile(sub).PK,
          ':prefix': GSI1_PREFIX.activeSeries,
        },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new ServiceUnavailableError();
}

/**
 * The user's series. With a pet (ownership checked, reads of an archived pet stay allowed): `Query PET#<id>
 * RSER#`. Without a pet and `active`: the sparse GSI1 (`RSER#`). Other states without a pet go through each pet.
 * At most 200 items, newest anchor first.
 */
export async function listSeries(input: {
  sub: string;
  petId?: string;
  state?: ListState;
}): Promise<ReminderSeriesView[]> {
  const { sub } = input;
  const state = input.state ?? 'active';
  let items: PlainItem[];
  if (input.petId !== undefined) {
    await loadOwnedPet(sub, input.petId);
    items = await querySeriesOfPet(input.petId);
  } else if (state === 'active') {
    items = await queryActiveSeriesOfUser(sub);
  } else {
    items = (await Promise.all((await ownerPetIds(sub)).map(querySeriesOfPet))).flat();
  }
  return items
    .filter((i) => i.ownerId === sub && (state === 'all' || i.state === state))
    .sort((a, b) => String(a.anchorDate).localeCompare(String(b.anchorDate)))
    .slice(0, REMINDER_FIELD_LIMITS.seriesListMax)
    .map(toSeriesView);
}

/** `GET /v1/reminders/{seriesId}`: the series, its current occurrence and its history. */
export async function getSeries(
  sub: string,
  seriesId: string,
  now = new Date(),
): Promise<SeriesDetailResult & { version: number }> {
  const series = await findOwnedSeries(sub, seriesId);
  await loadOwnedPet(sub, String(series.petId));
  const profile = await readPlanningProfile(sub);
  const detail = await buildSeriesDetail(series, todayInZone(profile.timeZone, now));
  return { ...detail, version: Number(series.version) };
}

// ---------------------------------------------------------------------------
// Cancel (004-F) and the pet listener (004-H)
// ---------------------------------------------------------------------------

export type CancelReason = 'user' | 'pet_inactive';

async function cancelPendingOccurrences(
  sub: string,
  series: PlainItem,
  reason: CancelReason,
  nowIso: string,
): Promise<number> {
  if (typeof series.currentSeq !== 'number') return 0;
  const petId = String(series.petId);
  const seriesId = seriesIdOf(series);
  const pending: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :lo AND :hi',
        FilterExpression: '#state = :pending',
        ExpressionAttributeNames: { '#state': 'state' },
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':lo': `OCC#${seriesId}#${padSeq(series.currentSeq)}`,
          ':hi': `OCC#${seriesId}#999999`,
          ':pending': 'pending',
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    pending.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) break;
  }
  let cancelled = 0;
  for (const occ of pending) {
    const ref = { petId, seriesId, seq: Number(occ.seq) };
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.reminderOccurrence(ref),
          UpdateExpression:
            'SET #state = :cancelled, cancelReason = :reason, closedAt = :now, updatedAt = :now, ' +
            'GSI1SK = :agenda, #version = #version + :one',
          ConditionExpression: '#state = :pending',
          ExpressionAttributeNames: { '#state': 'state', '#version': 'version' },
          ExpressionAttributeValues: {
            ':cancelled': 'cancelled',
            ':pending': 'pending',
            ':reason': reason,
            ':now': nowIso,
            ':one': 1,
            ':agenda': gsi1.agenda(
              sub,
              'cancelled',
              String(occ.dueDate),
              stringOrUndefined(occ.dueTime),
              ref,
            ).GSI1SK,
          },
        }),
      );
      cancelled += 1;
    } catch (err) {
      if (!isConditionFailed(err)) throw err; // already closed by a concurrent action: nothing to do
    }
  }
  return cancelled;
}

/** The series item after a cancel (no GSI1 key; `currentSeq` kept so that a re-run finds the pending items). */
async function markSeriesCancelled(
  sub: string,
  series: PlainItem,
  reason: CancelReason,
  expectedVersion: number | undefined,
  nowIso: string,
): Promise<PlainItem> {
  let current = series;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (current.state === 'cancelled') return current;
    if (expectedVersion !== undefined && expectedVersion !== Number(current.version)) {
      throw new ConflictError({ details: { current: toSeriesView(current) } });
    }
    const version = Number(current.version);
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.reminderSeries(String(current.petId), seriesIdOf(current)),
          UpdateExpression:
            'SET #state = :cancelled, cancelReason = :reason, updatedAt = :now, #version = :next ' +
            'REMOVE GSI1PK, GSI1SK',
          ConditionExpression: '#version = :v AND ownerId = :sub',
          ExpressionAttributeNames: { '#state': 'state', '#version': 'version' },
          ExpressionAttributeValues: {
            ':cancelled': 'cancelled',
            ':reason': reason,
            ':now': nowIso,
            ':next': version + 1,
            ':v': version,
            ':sub': sub,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }),
      );
      const updated: PlainItem = {
        ...current,
        state: 'cancelled',
        cancelReason: reason,
        updatedAt: nowIso,
        version: version + 1,
      };
      delete updated.GSI1PK;
      delete updated.GSI1SK;
      return updated;
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
      const fresh = conditionFailedItem(err);
      if (fresh?.ownerId !== sub) throw new NotFoundError();
      // Without If-Match (the pet listener) a version race is retried on the fresh item.
      if (expectedVersion !== undefined) {
        throw new ConflictError({ details: { current: toSeriesView(fresh) } });
      }
      current = fresh;
    }
  }
  throw new ServiceUnavailableError();
}

async function runCancel(
  sub: string,
  series: PlainItem,
  reason: CancelReason,
  expectedVersion: number | undefined,
  now: Date,
): Promise<PlainItem> {
  const nowIso = now.toISOString();
  const cancelled = await markSeriesCancelled(sub, series, reason, expectedVersion, nowIso);
  // A re-run on a cancelled series repeats these two idempotent steps before answering 200.
  await cancelPendingOccurrences(sub, cancelled, reason, nowIso);
  await cancelEntries(sub, { petId: String(cancelled.petId), seriesId: seriesIdOf(cancelled) });
  return cancelled;
}

/** `POST /v1/reminders/{seriesId}/cancel` (If-Match). History is kept; a cancelled series answers 200 again. */
export async function cancelSeries(input: {
  sub: string;
  seriesId: string;
  /** Required for the routes; an `internal` call (the record layer) needs none. */
  expectedVersion?: number;
  /** 005: the record layer cancels its own linked series; the `managed_by_record` guard is bypassed. */
  internal?: boolean;
  now?: Date;
  correlationId?: string;
}): Promise<SeriesDetailResult & { version: number }> {
  const now = input.now ?? new Date();
  const series = await findOwnedSeries(input.sub, input.seriesId);
  await loadOwnedPet(input.sub, String(series.petId));
  assertNotManaged(series, input.internal);
  const cancelled = await runCancel(input.sub, series, 'user', input.expectedVersion, now);
  const profile = await readPlanningProfile(input.sub);
  const fresh = (await getSeriesItem(String(cancelled.petId), input.seriesId)) ?? cancelled;
  logger.info('reminder series cancelled', {
    event: 'ReminderSeriesCancelled',
    correlationId: input.correlationId,
    petId: String(cancelled.petId),
    seriesId: input.seriesId,
  });
  const detail = await buildSeriesDetail(fresh, todayInZone(profile.timeZone, now));
  return { ...detail, version: Number(fresh.version) };
}

/**
 * FR-099, called by the pet-status listener when a pet becomes `deceased` or `rehomed`: every active series of the
 * pet becomes `cancelled` (`cancelReason: pet_inactive`), their pending occurrences too, and every `NE#<petId>#`
 * entry is deleted. Safe to re-run. A failure on one series does not stop the others; the first error is rethrown
 * at the end (the listener logs it, the sender's `PET_NOT_ACTIVE` check is the safety net).
 */
export async function cancelSeriesForPet(
  sub: string,
  petId: string,
  now: Date = new Date(),
): Promise<{ cancelledSeries: number }> {
  const all = await querySeriesOfPet(petId);
  const active = all.filter((s) => s.ownerId === sub && s.state === 'active');
  let cancelledSeries = 0;
  let firstError: Error | undefined;
  for (const series of active) {
    try {
      await runCancel(sub, series, 'pet_inactive', undefined, now);
      cancelledSeries += 1;
    } catch (err) {
      firstError ??= err instanceof Error ? err : new Error('cancel failed');
    }
  }
  await cancelEntries(sub, { petId });
  logger.info('reminder series cancelled for pet', {
    event: 'ReminderSeriesCancelledForPet',
    petId,
    cancelledSeries,
  });
  if (firstError !== undefined) throw firstError;
  return { cancelledSeries };
}

/**
 * 010 (CL-19, CL-20): cancels one trip series by its key. No list, no GSI1 and no BatchGetItem (the caller knows the
 * pet and the series id), so `api-travel` needs no grant beyond the table's. A missing series, another owner's series
 * and one that is not `active` are no-ops. Safe to re-run; history is kept, as for the user's own cancel.
 */
export async function cancelSeriesByKey(input: {
  sub: string;
  petId: string;
  seriesId: string;
  now?: Date;
}): Promise<'cancelled' | 'skipped'> {
  const series = await getSeriesItem(input.petId, input.seriesId);
  if (series?.ownerId !== input.sub || series.state !== 'active') return 'skipped';
  await runCancel(input.sub, series, 'user', undefined, input.now ?? new Date());
  return 'cancelled';
}

/**
 * 010 trip delete (CL-19): cancels every active series whose `sourceTripId` is `tripId` (default and deadline
 * reminders) in the partitions of the trip's pets, with one `Query PK = PET#<id>, SK begins_with RSER#` per pet. A
 * failure on one series does not stop the others; the first error is rethrown at the end.
 */
export async function cancelTripSeries(input: {
  sub: string;
  tripId: string;
  petIds: readonly string[];
  now?: Date;
}): Promise<{ cancelledSeries: number }> {
  const now = input.now ?? new Date();
  let cancelledSeries = 0;
  let firstError: Error | undefined;
  for (const petId of input.petIds) {
    const mine = (await querySeriesOfPet(petId)).filter(
      (s) => s.ownerId === input.sub && s.sourceTripId === input.tripId && s.state === 'active',
    );
    for (const series of mine) {
      try {
        await runCancel(input.sub, series, 'user', undefined, now);
        cancelledSeries += 1;
      } catch (err) {
        firstError ??= err instanceof Error ? err : new Error('cancel failed');
      }
    }
  }
  logger.info('trip reminder series cancelled', {
    event: 'TripSeriesCancelled',
    tripId: input.tripId,
    cancelledSeries,
  });
  if (firstError !== undefined) throw firstError;
  return { cancelledSeries };
}

// ---------------------------------------------------------------------------
// Delete (004-G)
// ---------------------------------------------------------------------------

/** Items deleted per request before answering 202 (CL-11: at most 1,000), and the time budget of the loop. */
export const DELETE_MAX_ITEMS = 1000;
export const DELETE_BUDGET_MS = 7000;

export type DeleteResult = { status: 'deleted' } | { status: 'deleting' };

/**
 * `DELETE /v1/reminders/{seriesId}` (If-Match): the occurrences and the entries first, then the `RSER` item LAST, so
 * a retried DELETE still finds the series and finishes (a deleted series answers 404). A series larger than the
 * budget answers `deleting` (202); the client retries.
 */
export async function deleteSeries(input: {
  sub: string;
  seriesId: string;
  /** Required for the routes; an `internal` call (the record layer) needs none (a chain step bumps the version). */
  expectedVersion?: number;
  /** 005: the record layer deletes its own series; the `managed_by_record` guard is bypassed. */
  internal?: boolean;
  maxItems?: number;
  budgetMs?: number;
  correlationId?: string;
}): Promise<DeleteResult> {
  const { sub, seriesId } = input;
  const started = Date.now();
  const series = await findOwnedSeries(sub, seriesId);
  const petId = String(series.petId);
  await loadOwnedPet(sub, petId);
  assertNotManaged(series, input.internal);
  if (input.expectedVersion !== undefined && input.expectedVersion !== Number(series.version)) {
    throw new ConflictError({ details: { current: toSeriesView(series) } });
  }

  const maxItems = input.maxItems ?? DELETE_MAX_ITEMS;
  const budgetMs = input.budgetMs ?? DELETE_BUDGET_MS;
  const occurrences: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ProjectionExpression: 'PK, SK',
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':prefix': `OCC#${seriesId}#`,
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    occurrences.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined || occurrences.length > maxItems) break;
  }

  const tooMany = occurrences.length > maxItems || startKey !== undefined;
  const batch = occurrences.slice(0, maxItems);
  for (let i = 0; i < batch.length; i += 25) {
    if (Date.now() - started > budgetMs) {
      logger.info('reminder series deletion continues', {
        event: 'ReminderSeriesDeleting',
        petId,
        seriesId,
      });
      return { status: 'deleting' };
    }
    await batchWrite(
      batch.slice(i, i + 25).map((o) => ({
        DeleteRequest: { Key: { PK: String(o.PK), SK: String(o.SK) } },
      })),
    );
  }
  if (tooMany) {
    logger.info('reminder series deletion continues', {
      event: 'ReminderSeriesDeleting',
      petId,
      seriesId,
    });
    return { status: 'deleting' };
  }

  await cancelEntries(sub, { petId, seriesId });
  try {
    await getDocClient().send(
      new DeleteCommand({
        TableName: mainTableName(),
        Key: keys.reminderSeries(petId, seriesId),
        ConditionExpression: 'ownerId = :sub',
        ExpressionAttributeValues: { ':sub': sub },
      }),
    );
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    throw new NotFoundError();
  }
  logger.info('reminder series deleted', {
    event: 'ReminderSeriesDeleted',
    correlationId: input.correlationId,
    petId,
    seriesId,
    occurrences: batch.length,
  });
  return { status: 'deleted' };
}
