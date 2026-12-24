// Occurrences of reminder series (CL-04 to CL-10; data-model sections 2.2, 3, 4) [US-032] [US-034] [US-035] [FR-086]
// [FR-088] [FR-093] [FR-094] [FR-095] [FR-096] [NFR-034].
// Domain functions, called by the occurrence routes (T016):
//   getOccurrence        004-B, materialised or projected
//   doneOccurrence       AP-19 transaction, `Idempotency-Key` (hashed `doneKey`), replay vs 409, `recordPrefill`
//   skipOccurrence       AP-19 (current), plain update (pending override), materialised as skipped (projected)
//   snoozeOccurrence, unsnoozeOccurrence    004-C (state + version condition, no condition on an absent field)
//   rescheduleOccurrence, editOccurrence    004-D (`this`) and 004-E (`following`, the split)
// Entries are rewritten right after each commit (`syncOccurrenceEntries`). Condition failures are read only through
// platform/ddb-errors.ts. Logs: ids and counts only.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type {
  DoneResult,
  OccurrenceActionResult,
  OccurrenceDetail,
  OccurrenceEdit,
  OccurrenceView,
  RescheduleInput,
  SkipInput,
  SnoozeInput,
} from '@truffe-pet-health/shared/api/reminders';
import {
  SNOOZE_PRESET_DAYS,
  completedOnIssue,
  isSnoozeUntilInWindow,
} from '@truffe-pet-health/shared/reminders/limits';
import { gsi1, keys, lsi1, type OccurrenceRef } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import {
  addDays,
  leadsFitInterval,
  nextAfter,
  occurrenceDate,
  type NextOccurrence,
  type SeriesSchedule,
} from '@truffe-pet-health/shared/time/index';
import { createHash, timingSafeEqual } from 'node:crypto';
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
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { loadOwnedPet, type PetMetaItem } from '../platform/ownership.ts';
import {
  cancelEntries,
  readPlanningProfile,
  type PlanningProfile,
} from '../notifications/materialise.ts';
import {
  OVERRIDE_CAP,
  assertDueDateInWindow,
  buildOccurrenceItem,
  buildSeriesItem,
  getOccurrenceItem,
  getSeriesItem,
  listOccurrenceItems,
  syncOccurrenceEntries,
} from './series.ts';
import {
  asArray,
  occurrenceActions,
  recordPrefillFor,
  seriesIdOf,
  seriesSchedule,
  toProjectedView,
  toOccurrenceView,
  toSeriesView,
  toTimeRecurrence,
  type StoredRecurrence,
} from './view.ts';

type TransactItems = NonNullable<Parameters<typeof transact>[0]>;

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

interface Ctx {
  sub: string;
  ref: OccurrenceRef;
  pet: PetMetaItem;
  series: PlainItem;
  /** The stored occurrence; undefined for a projected one. */
  occ: PlainItem | undefined;
  /** Due date of a projected occurrence. */
  projectedDate: string | undefined;
  profile: PlanningProfile;
  today: string;
  now: Date;
}

const timeOf = (item: PlainItem): string | undefined =>
  typeof item.dueTime === 'string' && item.dueTime !== '' ? item.dueTime : undefined;

async function loadContext(sub: string, ref: OccurrenceRef, now: Date): Promise<Ctx> {
  const pet = await loadOwnedPet(sub, ref.petId);
  const [series, occ, profile] = await Promise.all([
    getSeriesItem(ref.petId, ref.seriesId),
    getOccurrenceItem(ref),
    readPlanningProfile(sub),
  ]);
  if (series?.ownerId !== sub || (occ !== undefined && occ.ownerId !== sub)) {
    throw new NotFoundError();
  }
  const today = todayInZone(profile.timeZone, now);
  let projectedDate: string | undefined;
  if (occ === undefined) {
    const currentSeq = series.currentSeq;
    const date =
      series.state === 'active' && typeof currentSeq === 'number' && ref.seq > currentSeq
        ? occurrenceDate(seriesSchedule(series), ref.seq)
        : null;
    if (date === null) throw new NotFoundError();
    projectedDate = date;
  }
  return { sub, ref, pet, series, occ, projectedDate, profile, today, now };
}

/** The occurrence as a stored item: the real one, or the one a projected occurrence would become. */
function effectiveItem(ctx: Ctx): PlainItem {
  if (ctx.occ !== undefined) return ctx.occ;
  const { series } = ctx;
  return buildOccurrenceItem({
    sub: ctx.sub,
    ref: ctx.ref,
    title: String(series.title),
    category: String(series.category),
    dueDate: ctx.projectedDate ?? String(series.anchorDate),
    dueTime: timeOf(series),
    now: ctx.now.toISOString(),
  });
}

const isCurrent = (ctx: Ctx): boolean =>
  ctx.occ?.state === 'pending' &&
  ctx.series.state === 'active' &&
  ctx.series.currentSeq === ctx.ref.seq;

/** Version that `If-Match` and `ETag` use: the occurrence's, or the series' for a projected one. */
const etagVersionOf = (ctx: Ctx): number =>
  ctx.occ === undefined ? Number(ctx.series.version) : Number(ctx.occ.version);

function assertWritable(ctx: Ctx): void {
  if (ctx.pet.status !== 'active') {
    throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
  }
}

function assertOpen(ctx: Ctx): void {
  if (ctx.occ !== undefined && ctx.occ.state !== 'pending') {
    throw new ResourceReadOnlyError({ details: { reason: 'occurrence_closed' } });
  }
}

function assertVersion(ctx: Ctx, expected: number): void {
  if (expected !== etagVersionOf(ctx)) {
    throw new ConflictError({ details: { current: currentView(ctx) } });
  }
}

const currentView = (ctx: Ctx): OccurrenceView =>
  ctx.occ === undefined
    ? toProjectedView(ctx.series, ctx.ref.seq, String(ctx.projectedDate), ctx.today)
    : toOccurrenceView(ctx.occ, ctx.today, ctx.series);

const conflictFrom = (ctx: Ctx, item: PlainItem | undefined): never => {
  if (item?.ownerId !== ctx.sub) throw new NotFoundError();
  throw new ConflictError({ details: { current: toOccurrenceView(item, ctx.today, ctx.series) } });
};

const metaCheck = (ctx: Ctx): TransactItems[number] => ({
  ConditionCheck: {
    TableName: mainTableName(),
    Key: keys.pet(ctx.ref.petId),
    ConditionExpression: 'ownerId = :sub AND #status = :active',
    ExpressionAttributeNames: { '#status': 'status' },
    ExpressionAttributeValues: { ':sub': ctx.sub, ':active': 'active' },
    ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
  },
});

/** A failed META check: owner or missing -> 404, not active -> 409 `pet_not_active`. */
function failMeta(ctx: Ctx, item: PlainItem | undefined): never {
  if (item?.ownerId !== ctx.sub || item.status === 'deleting') throw new NotFoundError();
  throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
}

export interface OccurrenceOutcome {
  /** Version for the `ETag` header. */
  etagVersion: number;
}

// ---------------------------------------------------------------------------
// Read (004-B)
// ---------------------------------------------------------------------------

export async function getOccurrence(
  sub: string,
  ref: OccurrenceRef,
  now: Date = new Date(),
): Promise<OccurrenceDetail & OccurrenceOutcome> {
  const ctx = await loadContext(sub, ref, now);
  const view = currentView(ctx);
  return {
    occurrence: view,
    series: toSeriesView(ctx.series),
    current: isCurrent(ctx),
    actions: occurrenceActions({
      state: ctx.occ === undefined ? 'pending' : (ctx.occ.state as 'pending'),
      current: isCurrent(ctx),
      snoozed: view.snoozed,
      readOnly: ctx.pet.status !== 'active',
      hasSourceRecord: typeof ctx.series.sourceRecordId === 'string',
    }),
    etagVersion: etagVersionOf(ctx),
  };
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

/** `base64url(sha256(sub#key))[0..22]`: fixed size, the raw client key is never stored (F-12). */
export const doneKeyHash = (sub: string, key: string): string =>
  createHash('sha256').update(`${sub}#${key}`, 'utf8').digest('base64url').slice(0, 22);

const sameKey = (stored: unknown, wanted: string): boolean => {
  if (typeof stored !== 'string') return false;
  const a = Buffer.from(stored);
  const b = Buffer.from(wanted);
  return a.length === b.length && timingSafeEqual(a, b);
};

const closedKeys = (ctx: Ctx, occ: PlainItem): { GSI1SK: string } =>
  gsi1.agenda(ctx.sub, 'done', String(occ.dueDate), timeOf(occ), ctx.ref);

function closedOccurrence(ctx: Ctx, occ: PlainItem, patch: Record<string, unknown>): PlainItem {
  const nowIso = ctx.now.toISOString();
  return {
    ...occ,
    ...patch,
    ...closedKeys(ctx, occ),
    closedAt: nowIso,
    updatedAt: nowIso,
    version: Number(occ.version) + 1,
  };
}

const syncEntries = (ctx: Ctx, series: PlainItem, occ: PlainItem): Promise<void> =>
  syncOccurrenceEntries(ctx.sub, series, occ, ctx.profile, ctx.now);

// ---------------------------------------------------------------------------
// Done and skip of the current occurrence (AP-19)
// ---------------------------------------------------------------------------

type CloseMode = 'done' | 'skip';

interface CloseParams {
  mode: CloseMode;
  completedOn?: string;
  doneKey?: string;
  reason?: string;
  nowIso: string;
}

interface CloseResult {
  occurrence: PlainItem;
  series: PlainItem;
  next: PlainItem | null;
}

/** Every seq that `currentSeq` passes when it moves from `from` to `to` (both inclusive): leaves `materialisedSeqs`. */
const passedSeqs = (from: number, to: number): Set<number> => {
  const out = new Set<number>();
  for (let n = from; n <= to; n += 1) out.add(n);
  return out;
};

/** Closes the current occurrence, puts the next one and moves the series (one transaction of at most 4 items). */
async function closeCurrent(
  ctx: Ctx,
  p: CloseParams,
): Promise<CloseResult | { replay: PlainItem }> {
  const occ = ctx.occ!;
  const { series } = ctx;
  const seq = ctx.ref.seq;
  const schedule = seriesSchedule(series);
  const reanchor = p.mode === 'done' && series.repeatFrom !== 'due' && p.completedOn !== undefined;
  // After a completion the schedule restarts at the completed occurrence (CL-06): later dates come from there.
  const sched: SeriesSchedule = reanchor
    ? { ...schedule, anchorDate: p.completedOn!, anchorSeq: seq }
    : schedule;
  let candidate: NextOccurrence | null = nextAfter(sched, seq);
  let variant: 'put' | 'check' = 'put';
  const version = Number(occ.version);
  const seriesVersion = Number(series.version);

  const closePatch: Record<string, unknown> =
    p.mode === 'done'
      ? { state: 'done', completedOn: p.completedOn, doneKey: p.doneKey }
      : {
          state: 'skipped',
          ...(p.reason === undefined || p.reason === '' ? {} : { skipReason: p.reason }),
        };
  const closed = closedOccurrence(ctx, occ, closePatch);

  for (let attempt = 0; attempt < OVERRIDE_CAP + 2; attempt += 1) {
    const nextRef = candidate === null ? undefined : { ...ctx.ref, seq: candidate.seq };
    const nextItem =
      candidate === null || nextRef === undefined
        ? undefined
        : buildOccurrenceItem({
            sub: ctx.sub,
            ref: nextRef,
            title: String(series.title),
            category: String(series.category),
            dueDate: candidate.dueDate,
            dueTime: timeOf(series),
            now: p.nowIso,
          });

    const occSet =
      p.mode === 'done'
        ? 'SET #state = :to, completedOn = :co, doneKey = :dk, closedAt = :now, updatedAt = :now, GSI1SK = :agenda, #version = :nv'
        : `SET #state = :to, closedAt = :now, updatedAt = :now, GSI1SK = :agenda, #version = :nv${closed.skipReason === undefined ? '' : ', skipReason = :sr'}`;
    const occValues: Record<string, unknown> = {
      ':pending': 'pending',
      ':to': closePatch.state,
      ':now': p.nowIso,
      ':agenda': closed.GSI1SK,
      ':nv': version + 1,
      ':v': version,
      ...(p.mode === 'done' ? { ':co': p.completedOn, ':dk': p.doneKey } : {}),
      ...(closed.skipReason === undefined ? {} : { ':sr': closed.skipReason }),
    };

    const seriesSet =
      candidate === null
        ? 'SET #state = :ended, updatedAt = :now, #version = :nv REMOVE currentSeq, GSI1PK, GSI1SK, #ms'
        : `SET currentSeq = :cs, updatedAt = :now, #version = :nv${reanchor ? ', anchorDate = :ad, anchorSeq = :as' : ''} DELETE #ms :passed`;
    const seriesValues: Record<string, unknown> = {
      ':now': p.nowIso,
      ':nv': seriesVersion + 1,
      ':v': seriesVersion,
      ':sub': ctx.sub,
      ...(candidate === null
        ? { ':ended': 'ended' }
        : { ':cs': candidate.seq, ':passed': passedSeqs(seq, candidate.seq) }),
      ...(candidate !== null && reanchor ? { ':ad': p.completedOn, ':as': seq } : {}),
    };

    const items: TransactItems = [
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.reminderOccurrence(ctx.ref),
          UpdateExpression: occSet,
          ConditionExpression: '#state = :pending AND #version = :v',
          ExpressionAttributeNames: { '#state': 'state', '#version': 'version' },
          ExpressionAttributeValues: occValues,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.reminderSeries(ctx.ref.petId, ctx.ref.seriesId),
          UpdateExpression: seriesSet,
          ConditionExpression: '#version = :v AND ownerId = :sub',
          ExpressionAttributeNames:
            candidate === null
              ? { '#state': 'state', '#version': 'version', '#ms': 'materialisedSeqs' }
              : { '#version': 'version', '#ms': 'materialisedSeqs' },
          ExpressionAttributeValues: seriesValues,
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      metaCheck(ctx),
    ];
    if (nextItem !== undefined && nextRef !== undefined) {
      items.push(
        variant === 'put'
          ? {
              Put: {
                TableName: mainTableName(),
                Item: nextItem,
                ConditionExpression: 'attribute_not_exists(PK)',
                ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
              },
            }
          : {
              ConditionCheck: {
                TableName: mainTableName(),
                Key: keys.reminderOccurrence(nextRef),
                ConditionExpression: 'attribute_exists(PK) AND #state = :pending',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: { ':pending': 'pending' },
                ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
              },
            },
      );
    }

    try {
      await transact(items);
    } catch (err) {
      const [o, s, m, n] = cancellationReasons(err);
      if (o?.code === 'ConditionalCheckFailed') {
        const cur = o.item;
        if (cur?.state === 'done' && p.mode === 'done' && sameKey(cur.doneKey, p.doneKey ?? '')) {
          return { replay: cur };
        }
        return conflictFrom(ctx, cur);
      }
      if (s?.code === 'ConditionalCheckFailed') {
        if (s.item?.ownerId !== ctx.sub) throw new NotFoundError();
        throw new ConflictError({ details: { current: toSeriesView(s.item) } });
      }
      if (m?.code === 'ConditionalCheckFailed') failMeta(ctx, m.item);
      if (n?.code === 'ConditionalCheckFailed' && candidate !== null) {
        // The next seq already holds an item (an override, or a projected one that was skipped).
        const existing = n.item ?? (await getOccurrenceItem({ ...ctx.ref, seq: candidate.seq }));
        if (existing?.state === 'pending') variant = 'check';
        else if (existing !== undefined) {
          candidate = nextAfter(sched, candidate.seq); // closed: the series moves on to the following seq
          variant = 'put';
        } else variant = 'put';
        continue;
      }
      throw err;
    }

    const seriesAfter: PlainItem = { ...series, updatedAt: p.nowIso, version: seriesVersion + 1 };
    if (candidate === null) {
      seriesAfter.state = 'ended';
      delete seriesAfter.currentSeq;
      delete seriesAfter.GSI1PK;
      delete seriesAfter.GSI1SK;
    } else {
      seriesAfter.currentSeq = candidate.seq;
      if (reanchor) {
        seriesAfter.anchorDate = p.completedOn;
        seriesAfter.anchorSeq = seq;
      }
    }
    let nextStored: PlainItem | null = null;
    if (candidate !== null) {
      nextStored =
        variant === 'put'
          ? nextItem!
          : ((await getOccurrenceItem({ ...ctx.ref, seq: candidate.seq })) ?? null);
    }
    return { occurrence: closed, series: seriesAfter, next: nextStored };
  }
  throw new ConflictError({ details: { current: currentView(ctx) } });
}

/** After a close: pending entries of the closed occurrence go, the next one is planned. */
async function syncAfterClose(ctx: Ctx, result: CloseResult): Promise<void> {
  await syncEntries(ctx, result.series, result.occurrence);
  if (result.next !== null) await syncEntries(ctx, result.series, result.next);
}

export interface DoneOutcome extends OccurrenceOutcome {
  result: DoneResult;
  /** True when the same `Idempotency-Key` had already completed this occurrence (200 + `Idempotent-Replay`). */
  replay: boolean;
}

const doneResult = (
  ctx: Ctx,
  occ: PlainItem,
  series: PlainItem,
  next: PlainItem | null,
): DoneResult => ({
  occurrence: toOccurrenceView(occ, ctx.today, series),
  series: toSeriesView(series),
  next: next === null ? null : toOccurrenceView(next, ctx.today, series),
  recordPrefill:
    occ.state === 'done'
      ? recordPrefillFor(occ, String(occ.completedOn), seriesIdOf(series))
      : null,
});

/**
 * `POST /v1/occurrences/{id}/done` (CL-06). `Idempotency-Key` required: the key is stored hashed on the closed
 * occurrence. Same key -> replay (200, the entries are rewritten again so a crash after the commit heals); another
 * key on a done occurrence -> 409 `VERSION_CONFLICT` with the occurrence; not the current occurrence -> 409
 * `RESOURCE_READ_ONLY` `occurrence_not_current`; closed otherwise -> `occurrence_closed`.
 */
export async function doneOccurrence(input: {
  sub: string;
  ref: OccurrenceRef;
  idempotencyKey: string;
  completedOn?: string;
  now?: Date;
  correlationId?: string;
}): Promise<DoneOutcome> {
  const now = input.now ?? new Date();
  const ctx = await loadContext(input.sub, input.ref, now);
  const doneKey = doneKeyHash(input.sub, input.idempotencyKey);

  const replay = async (cur: PlainItem): Promise<DoneOutcome> => {
    const series = (await getSeriesItem(ctx.ref.petId, ctx.ref.seriesId)) ?? ctx.series;
    const nextSeq = typeof series.currentSeq === 'number' ? series.currentSeq : undefined;
    const next =
      nextSeq !== undefined && nextSeq > ctx.ref.seq
        ? ((await getOccurrenceItem({ ...ctx.ref, seq: nextSeq })) ?? null)
        : null;
    if (next !== null) await syncEntries(ctx, series, next);
    return {
      result: doneResult(ctx, cur, series, next),
      replay: true,
      etagVersion: Number(cur.version),
    };
  };

  if (ctx.occ?.state === 'done') {
    if (sameKey(ctx.occ.doneKey, doneKey)) return replay(ctx.occ);
    throw new ConflictError({ details: { current: currentView(ctx) } });
  }
  if (ctx.occ !== undefined && ctx.occ.state !== 'pending') {
    throw new ResourceReadOnlyError({ details: { reason: 'occurrence_closed' } });
  }
  if (!isCurrent(ctx)) {
    throw new ResourceReadOnlyError({ details: { reason: 'occurrence_not_current' } });
  }
  assertWritable(ctx);

  const completedOn = input.completedOn ?? ctx.today;
  const issue = completedOnIssue(completedOn, ctx.today);
  if (issue !== undefined) throw validationFailed([{ path: ['body', 'completedOn'], code: issue }]);

  const out = await closeCurrent(ctx, {
    mode: 'done',
    completedOn,
    doneKey,
    nowIso: now.toISOString(),
  });
  if ('replay' in out) return replay(out.replay);
  await syncAfterClose(ctx, out);
  logger.info('occurrence done', {
    event: 'OccurrenceDone',
    correlationId: input.correlationId,
    petId: ctx.ref.petId,
    seriesId: ctx.ref.seriesId,
    seq: ctx.ref.seq,
  });
  return {
    result: doneResult(ctx, out.occurrence, out.series, out.next),
    replay: false,
    etagVersion: Number(out.occurrence.version),
  };
}

/** Materialises a projected occurrence with the given overrides (`attribute_not_exists`, series version checked). */
async function materialise(
  ctx: Ctx,
  expected: number,
  build: (item: PlainItem) => PlainItem,
): Promise<PlainItem> {
  assertVersion(ctx, expected);
  const item = build(effectiveItem(ctx));
  try {
    await transact([
      {
        Put: {
          TableName: mainTableName(),
          Item: item,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        // CR-01/CR-08: records the seq in the series set (exact cap, calendar and digest hide the projected twin).
        // No version bump and no updatedAt, so the `If-Match` of the other projected occurrences still holds.
        Update: {
          TableName: mainTableName(),
          Key: keys.reminderSeries(ctx.ref.petId, ctx.ref.seriesId),
          UpdateExpression: 'ADD #ms :seq',
          ConditionExpression:
            '#version = :v AND #state = :active AND (attribute_not_exists(#ms) OR size(#ms) < :cap)',
          ExpressionAttributeNames: {
            '#version': 'version',
            '#state': 'state',
            '#ms': 'materialisedSeqs',
          },
          ExpressionAttributeValues: {
            ':v': Number(ctx.series.version),
            ':active': 'active',
            ':seq': new Set([ctx.ref.seq]),
            ':cap': OVERRIDE_CAP,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      metaCheck(ctx),
    ]);
  } catch (err) {
    const [o, s, m] = cancellationReasons(err);
    if (o?.code === 'ConditionalCheckFailed') return conflictFrom(ctx, o.item);
    if (s?.code === 'ConditionalCheckFailed') {
      if (s.item?.ownerId !== ctx.sub) throw new NotFoundError();
      if (s.item.version === Number(ctx.series.version) && s.item.state === 'active') {
        // Only the size condition failed: the CL-09 cap.
        throw validationFailed([{ path: ['body'], code: 'too_many_overrides' }]);
      }
      throw new ConflictError({ details: { current: toSeriesView(s.item) } });
    }
    if (m?.code === 'ConditionalCheckFailed') failMeta(ctx, m.item);
    throw err;
  }
  return item;
}

/**
 * `POST /v1/occurrences/{id}/skip` (CL-08, If-Match). The current occurrence closes and the next one comes from the
 * due-date schedule; a pending override is closed alone; a projected occurrence is materialised as `skipped`.
 */
export async function skipOccurrence(input: {
  sub: string;
  ref: OccurrenceRef;
  expectedVersion: number;
  body?: SkipInput;
  now?: Date;
  correlationId?: string;
}): Promise<DoneResult & OccurrenceOutcome> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const ctx = await loadContext(input.sub, input.ref, now);
  assertOpen(ctx);
  assertWritable(ctx);
  assertVersion(ctx, input.expectedVersion);
  const reason = input.body?.reason;
  const skipPatch = {
    state: 'skipped',
    ...(reason === undefined || reason === '' ? {} : { skipReason: reason }),
  };

  if (ctx.occ === undefined) {
    const item = await materialise(ctx, input.expectedVersion, (base) =>
      closedOccurrence(ctx, { ...base, version: 0 }, skipPatch),
    );
    return {
      occurrence: toOccurrenceView(item, ctx.today, ctx.series),
      series: toSeriesView(ctx.series),
      next: null,
      etagVersion: Number(item.version),
    };
  }

  if (isCurrent(ctx)) {
    const out = await closeCurrent(ctx, {
      mode: 'skip',
      ...(reason === undefined ? {} : { reason }),
      nowIso,
    });
    if ('replay' in out) throw new ConflictError({ details: { current: currentView(ctx) } });
    await syncAfterClose(ctx, out);
    logger.info('occurrence skipped', {
      event: 'OccurrenceSkipped',
      correlationId: input.correlationId,
      petId: ctx.ref.petId,
      seriesId: ctx.ref.seriesId,
      seq: ctx.ref.seq,
    });
    return {
      occurrence: toOccurrenceView(out.occurrence, ctx.today, out.series),
      series: toSeriesView(out.series),
      next: out.next === null ? null : toOccurrenceView(out.next, ctx.today, out.series),
      etagVersion: Number(out.occurrence.version),
    };
  }

  // A pending override after the current occurrence: closed alone.
  const closed = closedOccurrence(ctx, ctx.occ, skipPatch);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.reminderOccurrence(ctx.ref),
        UpdateExpression:
          'SET #state = :skipped, closedAt = :now, updatedAt = :now, GSI1SK = :agenda, #version = :nv' +
          (closed.skipReason === undefined ? '' : ', skipReason = :sr'),
        ConditionExpression: '#state = :pending AND #version = :v',
        ExpressionAttributeNames: { '#state': 'state', '#version': 'version' },
        ExpressionAttributeValues: {
          ':skipped': 'skipped',
          ':pending': 'pending',
          ':now': nowIso,
          ':agenda': closed.GSI1SK,
          ':nv': Number(ctx.occ.version) + 1,
          ':v': Number(ctx.occ.version),
          ...(closed.skipReason === undefined ? {} : { ':sr': closed.skipReason }),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (err) {
    if (isConditionFailed(err)) return conflictFrom(ctx, conditionFailedItem(err));
    throw err;
  }
  return {
    occurrence: toOccurrenceView(closed, ctx.today, ctx.series),
    series: toSeriesView(ctx.series),
    next: null,
    etagVersion: Number(closed.version),
  };
}

// ---------------------------------------------------------------------------
// Snooze (004-C)
// ---------------------------------------------------------------------------

function requireCurrentPending(ctx: Ctx): PlainItem {
  assertOpen(ctx);
  if (ctx.occ === undefined || !isCurrent(ctx)) {
    throw new ResourceReadOnlyError({ details: { reason: 'occurrence_not_current' } });
  }
  return ctx.occ;
}

async function updateOccurrence(
  ctx: Ctx,
  occ: PlainItem,
  expression: string,
  values: Record<string, unknown>,
  names: Record<string, string>,
): Promise<void> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.reminderOccurrence(ctx.ref),
        UpdateExpression: expression,
        ConditionExpression: '#state = :pending AND #version = :v',
        ExpressionAttributeNames: { '#state': 'state', '#version': 'version', ...names },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':v': Number(occ.version),
          ...values,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
  } catch (err) {
    if (isConditionFailed(err)) conflictFrom(ctx, conditionFailedItem(err));
    throw err;
  }
}

/**
 * `POST /v1/occurrences/{id}/snooze` (CL-07, If-Match): `snoozedUntil` on the current pending occurrence. The race
 * with a concurrent close is closed by the state condition (the item holds no `currentSeq`, F-13). The entries are
 * re-planned: the ones before the wake-up go, `S001` is planned at `snoozedUntil`.
 */
export async function snoozeOccurrence(input: {
  sub: string;
  ref: OccurrenceRef;
  expectedVersion: number;
  snooze: SnoozeInput;
  now?: Date;
}): Promise<OccurrenceActionResult & OccurrenceOutcome> {
  const now = input.now ?? new Date();
  const ctx = await loadContext(input.sub, input.ref, now);
  const occ = requireCurrentPending(ctx);
  assertWritable(ctx);
  assertVersion(ctx, input.expectedVersion);
  const until =
    'preset' in input.snooze
      ? addDays(ctx.today, SNOOZE_PRESET_DAYS[input.snooze.preset])
      : input.snooze.until;
  if (!isSnoozeUntilInWindow(until, ctx.today)) {
    throw validationFailed([
      { path: ['body', 'until' in input.snooze ? 'until' : 'preset'], code: 'out_of_range' },
    ]);
  }
  const nowIso = now.toISOString();
  await updateOccurrence(
    ctx,
    occ,
    'SET snoozedUntil = :until, updatedAt = :now, #version = :nv',
    { ':until': until, ':now': nowIso, ':nv': Number(occ.version) + 1 },
    {},
  );
  const updated: PlainItem = {
    ...occ,
    snoozedUntil: until,
    updatedAt: nowIso,
    version: Number(occ.version) + 1,
  };
  await syncEntries(ctx, ctx.series, updated);
  return {
    occurrence: toOccurrenceView(updated, ctx.today, ctx.series),
    series: toSeriesView(ctx.series),
    etagVersion: Number(updated.version),
  };
}

/** `DELETE /v1/occurrences/{id}/snooze` (CL-07): ends the snooze, re-plans the normal entries. 200 when there was none. */
export async function unsnoozeOccurrence(input: {
  sub: string;
  ref: OccurrenceRef;
  expectedVersion: number;
  now?: Date;
}): Promise<OccurrenceActionResult & OccurrenceOutcome> {
  const now = input.now ?? new Date();
  const ctx = await loadContext(input.sub, input.ref, now);
  const occ = requireCurrentPending(ctx);
  assertWritable(ctx);
  if (typeof occ.snoozedUntil !== 'string' || occ.snoozedUntil === '') {
    return {
      occurrence: toOccurrenceView(occ, ctx.today, ctx.series),
      series: toSeriesView(ctx.series),
      etagVersion: Number(occ.version),
    };
  }
  assertVersion(ctx, input.expectedVersion);
  const nowIso = now.toISOString();
  await updateOccurrence(
    ctx,
    occ,
    'REMOVE snoozedUntil SET updatedAt = :now, #version = :nv',
    { ':now': nowIso, ':nv': Number(occ.version) + 1 },
    {},
  );
  const updated: PlainItem = { ...occ, updatedAt: nowIso, version: Number(occ.version) + 1 };
  delete updated.snoozedUntil;
  await syncEntries(ctx, ctx.series, updated);
  return {
    occurrence: toOccurrenceView(updated, ctx.today, ctx.series),
    series: toSeriesView(ctx.series),
    etagVersion: Number(updated.version),
  };
}

// ---------------------------------------------------------------------------
// Edit `this` and reschedule (004-D)
// ---------------------------------------------------------------------------

interface ThisChanges {
  dueDate?: string | undefined;
  /** `null` clears the time, `undefined` keeps it. */
  dueTime?: string | null | undefined;
  title?: string | undefined;
  /** `null` clears the override. */
  notes?: string | null | undefined;
}

const overrideFields = (c: ThisChanges): string[] =>
  (['dueDate', 'dueTime', 'title', 'notes'] as const).filter((f) => c[f] !== undefined);

async function editThis(
  ctx: Ctx,
  expected: number,
  changes: ThisChanges,
): Promise<OccurrenceActionResult & OccurrenceOutcome> {
  assertOpen(ctx);
  assertWritable(ctx);
  assertVersion(ctx, expected);
  if (changes.dueDate !== undefined) {
    assertDueDateInWindow(changes.dueDate, ctx.today, ['body', 'dueDate']);
  }
  const fields = overrideFields(changes);
  if (fields.length === 0)
    throw validationFailed([{ path: ['body', 'changes'], code: 'no_changes' }]);
  const nowIso = ctx.now.toISOString();
  const base = effectiveItem(ctx);
  const dueDate = changes.dueDate ?? String(base.dueDate);
  const dueTime = changes.dueTime === undefined ? timeOf(base) : (changes.dueTime ?? undefined);

  const apply = (item: PlainItem): PlainItem => {
    const out: PlainItem = {
      ...item,
      dueDate,
      ...(changes.title === undefined ? {} : { title: changes.title }),
      overrides: new Set([...asArray(item.overrides), ...fields]),
      ...lsi1.occurrenceByDue(dueDate, ctx.ref),
      ...gsi1.agenda(ctx.sub, 'pending', dueDate, dueTime, ctx.ref),
      updatedAt: nowIso,
    };
    if (dueTime === undefined) delete out.dueTime;
    else out.dueTime = dueTime;
    if (changes.notes === null) delete out.notes;
    else if (changes.notes !== undefined) out.notes = changes.notes;
    return out;
  };

  let stored: PlainItem;
  if (ctx.occ === undefined) {
    stored = await materialise(ctx, expected, (item) => apply({ ...item, version: 1 }));
  } else {
    const occ = ctx.occ;
    const sets = ['updatedAt = :now', '#version = :nv'];
    const removes: string[] = [];
    const values: Record<string, unknown> = {
      ':now': nowIso,
      ':nv': Number(occ.version) + 1,
      ':ov': new Set(fields),
    };
    if (changes.dueDate !== undefined || changes.dueTime !== undefined) {
      sets.push('dueDate = :dd', 'LSI1SK = :lsi', 'GSI1SK = :agenda');
      values[':dd'] = dueDate;
      values[':lsi'] = lsi1.occurrenceByDue(dueDate, ctx.ref).LSI1SK;
      values[':agenda'] = gsi1.agenda(ctx.sub, 'pending', dueDate, dueTime, ctx.ref).GSI1SK;
    }
    if (changes.dueTime === null) removes.push('dueTime');
    else if (changes.dueTime !== undefined) {
      sets.push('dueTime = :dt');
      values[':dt'] = changes.dueTime;
    }
    if (changes.title !== undefined) {
      sets.push('title = :title');
      values[':title'] = changes.title;
    }
    if (changes.notes === null) removes.push('notes');
    else if (changes.notes !== undefined) {
      sets.push('notes = :notes');
      values[':notes'] = changes.notes;
    }
    const expression =
      `SET ${sets.join(', ')}` +
      (removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : '') +
      ' ADD overrides :ov';
    await updateOccurrence(ctx, occ, expression, values, {});
    stored = { ...apply(occ), version: Number(occ.version) + 1 };
  }

  if (changes.dueDate !== undefined || changes.dueTime !== undefined) {
    await syncEntries(ctx, ctx.series, stored);
  }
  logger.info('occurrence edited', {
    event: 'OccurrenceEdited',
    petId: ctx.ref.petId,
    seriesId: ctx.ref.seriesId,
    seq: ctx.ref.seq,
    fields,
  });
  return {
    occurrence: toOccurrenceView(stored, ctx.today, ctx.series),
    series: toSeriesView(ctx.series),
    etagVersion: Number(stored.version),
  };
}

/** `POST /v1/occurrences/{id}/reschedule` (CL-10, If-Match): the date part of `scope: 'this'`; entries follow. */
export async function rescheduleOccurrence(input: {
  sub: string;
  ref: OccurrenceRef;
  expectedVersion: number;
  body: RescheduleInput;
  now?: Date;
}): Promise<OccurrenceActionResult & OccurrenceOutcome> {
  const ctx = await loadContext(input.sub, input.ref, input.now ?? new Date());
  return editThis(ctx, input.expectedVersion, {
    dueDate: input.body.dueDate,
    ...(input.body.dueTime === undefined ? {} : { dueTime: input.body.dueTime }),
  });
}

// ---------------------------------------------------------------------------
// Edit `following`: the split (004-E)
// ---------------------------------------------------------------------------

async function splitSeries(
  ctx: Ctx,
  expected: number,
  changes: OccurrenceEdit['changes'],
): Promise<OccurrenceActionResult & OccurrenceOutcome> {
  assertOpen(ctx);
  assertWritable(ctx);
  assertVersion(ctx, expected);
  const { sub, series, ref } = ctx;
  const seq = ref.seq;
  const nowIso = ctx.now.toISOString();
  const base = effectiveItem(ctx);
  const oldRecurrence = (series.recurrence as StoredRecurrence | undefined) ?? { type: 'none' };

  // Remaining count of "ends after N" carries over (CL-09): seqs seq..N stay.
  const carried: StoredRecurrence =
    oldRecurrence.type === 'every' && oldRecurrence.ends.type === 'after'
      ? {
          ...oldRecurrence,
          ends: { type: 'after', count: Math.max(1, oldRecurrence.ends.count - seq + 1) },
        }
      : oldRecurrence;
  const recurrence = changes.recurrence ?? carried;
  const anchorDate = changes.dueDate ?? String(base.dueDate);
  const dueTime = changes.dueTime === undefined ? timeOf(base) : (changes.dueTime ?? undefined);
  const leadDays = changes.leadDays ?? asArray<number>(series.leadDays);
  const channels = changes.channels ?? asArray(series.channels);

  assertDueDateInWindow(anchorDate, ctx.today, ['body', 'changes', 'dueDate']);
  if (!leadsFitInterval(leadDays, toTimeRecurrence(recurrence))) {
    throw validationFailed([
      { path: ['body', 'changes', 'leadDays'], code: 'lead_exceeds_interval' },
    ]);
  }
  if (
    recurrence.type === 'every' &&
    recurrence.ends.type === 'on' &&
    recurrence.ends.date < anchorDate
  ) {
    throw validationFailed([
      { path: ['body', 'changes', 'recurrence', 'ends', 'date'], code: 'ends_before_start' },
    ]);
  }

  const newSeriesId = idFromKey(sub, 'split', `${ref.seriesId}#${seq}`);
  const title = changes.title ?? String(base.title);
  const notes =
    changes.notes === undefined
      ? typeof base.notes === 'string'
        ? base.notes
        : (series.notes as string | undefined)
      : (changes.notes ?? undefined);
  const newSeries = buildSeriesItem({
    sub,
    petId: ref.petId,
    seriesId: newSeriesId,
    kind: typeof series.kind === 'string' ? series.kind : 'reminder',
    title,
    category: changes.category ?? String(series.category),
    anchorDate,
    dueTime,
    recurrence,
    repeatFrom:
      changes.repeatFrom ??
      (typeof series.repeatFrom === 'string' ? series.repeatFrom : 'completion'),
    leadDays,
    channels,
    notes,
    sourceRecordId: typeof series.sourceRecordId === 'string' ? series.sourceRecordId : undefined,
    sourceTripId: typeof series.sourceTripId === 'string' ? series.sourceTripId : undefined,
    splitFrom: { seriesId: ref.seriesId, seq },
    now: nowIso,
  });
  const newRef = { petId: ref.petId, seriesId: newSeriesId, seq: 1 };
  const snoozedUntil =
    isCurrent(ctx) && typeof ctx.occ?.snoozedUntil === 'string' ? ctx.occ.snoozedUntil : undefined;
  const newOcc = buildOccurrenceItem({
    sub,
    ref: newRef,
    title,
    category: String(newSeries.category),
    dueDate: anchorDate,
    dueTime,
    now: nowIso,
    ...(snoozedUntil === undefined ? {} : { extra: { snoozedUntil } }),
  });

  // Old pending items at or after the split: the occurrence itself (when stored) and the overrides after it.
  const pending: PlainItem[] = (await listOccurrenceItems(ref.petId, ref.seriesId)).filter(
    (o) => o.state === 'pending' && Number(o.seq) >= seq,
  );
  if (pending.length > 90) {
    throw new LimitReachedError({ details: { limit: 'occurrence_overrides', max: OVERRIDE_CAP } });
  }

  const seriesVersion = Number(series.version);
  const oldEnds = typeof series.currentSeq === 'number' && series.currentSeq >= seq;
  // Stored overrides at or after the split leave the set. The size condition closes the race with a concurrent
  // `materialise` (which does not bump the version): a pending override would be orphaned.
  const materialised = asArray<number>(series.materialisedSeqs);
  const gone = new Set(materialised.filter((n) => n >= seq));
  const sizeCondition =
    materialised.length > 0 ? ' AND size(#ms) = :n' : ' AND attribute_not_exists(#ms)';
  const msClause = oldEnds ? '' : gone.size > 0 ? ' DELETE #ms :gone' : '';
  const items: TransactItems = [
    metaCheck(ctx),
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.reminderSeries(ref.petId, ref.seriesId),
        UpdateExpression: oldEnds
          ? 'SET endsBeforeSeq = :ebs, #state = :ended, updatedAt = :now, #version = :nv REMOVE currentSeq, GSI1PK, GSI1SK, #ms'
          : `SET endsBeforeSeq = :ebs, updatedAt = :now, #version = :nv${msClause}`,
        ConditionExpression: `#version = :v AND ownerId = :sub${sizeCondition}`,
        ExpressionAttributeNames: {
          '#version': 'version',
          '#ms': 'materialisedSeqs',
          ...(oldEnds ? { '#state': 'state' } : {}),
        },
        ExpressionAttributeValues: {
          ':ebs': seq,
          ':now': nowIso,
          ':nv': seriesVersion + 1,
          ':v': seriesVersion,
          ':sub': sub,
          ...(oldEnds ? { ':ended': 'ended' } : {}),
          ...(materialised.length > 0 ? { ':n': materialised.length } : {}),
          ...(!oldEnds && gone.size > 0 ? { ':gone': gone } : {}),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    {
      Put: {
        TableName: mainTableName(),
        Item: newSeries,
        ConditionExpression: 'attribute_not_exists(PK)',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    {
      Put: {
        TableName: mainTableName(),
        Item: newOcc,
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
    ...pending.map((o): TransactItems[number] => ({
      Delete: {
        TableName: mainTableName(),
        Key: { PK: String(o.PK), SK: String(o.SK) },
        ConditionExpression: '#state = :pending',
        ExpressionAttributeNames: { '#state': 'state' },
        ExpressionAttributeValues: { ':pending': 'pending' },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    })),
  ];

  let replay = false;
  try {
    await transact(items);
  } catch (err) {
    const reasons = cancellationReasons(err);
    const [m, s, n] = [reasons[0], reasons[1], reasons[2]];
    if (n?.code === 'ConditionalCheckFailed' && n.item !== undefined) {
      // The split of this occurrence already happened (a retried PATCH): answer with its result.
      if (n.item.ownerId !== sub) throw new NotFoundError();
      replay = true;
    } else if (s?.code === 'ConditionalCheckFailed') {
      if (s.item?.ownerId !== sub) throw new NotFoundError();
      throw new ConflictError({ details: { current: toSeriesView(s.item) } });
    } else if (m?.code === 'ConditionalCheckFailed') failMeta(ctx, m.item);
    else if (reasons.slice(4).some((r) => r.code === 'ConditionalCheckFailed')) {
      const failed = reasons.slice(4).find((r) => r.code === 'ConditionalCheckFailed');
      return conflictFrom(ctx, failed?.item);
    } else throw err;
  }

  const storedSeries = replay ? await getSeriesItem(ref.petId, newSeriesId) : newSeries;
  const storedOcc = replay ? await getOccurrenceItem(newRef) : newOcc;
  if (storedSeries === undefined || storedOcc === undefined) throw new NotFoundError();
  await cancelEntries(sub, { petId: ref.petId, seriesId: ref.seriesId, fromSeq: seq });
  await syncOccurrenceEntries(sub, storedSeries, storedOcc, ctx.profile, ctx.now);
  logger.info('reminder series split', {
    event: 'ReminderSeriesSplit',
    petId: ref.petId,
    seriesId: ref.seriesId,
    newSeriesId,
    seq,
    removed: pending.length,
    replay,
  });
  return {
    occurrence: toOccurrenceView(storedOcc, ctx.today, storedSeries),
    series: toSeriesView(storedSeries),
    etagVersion: Number(storedOcc.version),
  };
}

/**
 * `PATCH /v1/occurrences/{id}` (CL-09, If-Match). `this` writes an override on the occurrence (materialised on
 * demand); `following` splits the series. A non-recurring reminder ignores the scope (`this`).
 */
export async function editOccurrence(input: {
  sub: string;
  ref: OccurrenceRef;
  expectedVersion: number;
  body: OccurrenceEdit;
  now?: Date;
}): Promise<OccurrenceActionResult & OccurrenceOutcome> {
  const ctx = await loadContext(input.sub, input.ref, input.now ?? new Date());
  const recurring = (ctx.series.recurrence as StoredRecurrence | undefined)?.type === 'every';
  const { scope, changes } = input.body;
  if (scope === 'following' && recurring) {
    return splitSeries(ctx, input.expectedVersion, changes);
  }
  return editThis(ctx, input.expectedVersion, {
    dueDate: changes.dueDate,
    dueTime: changes.dueTime,
    title: changes.title,
    notes: changes.notes,
  });
}
