// Trip writes (spec 010 CL-12, CL-15, CL-16, CL-19; data-model 010 section 3 and the T002 amendments F-04 to F-12)
// [FR-158] [FR-164] [FR-169] [NFR-010] [NFR-034]. Four transactions on the main table, each with a
// `ClientRequestToken` that is a digest of the built request (an SDK retry resends the identical request):
//   createTripTx   Put `TRIP#` + `TRIPREF#` x n + first `RES#`, Update `COUNTERS` (`tripCount`), ConditionCheck `META` x n
//                  (<= 23 items). `defaultReminder` is part of the trip put (F-12).
//   updateTripTx   Update `TRIP#` (`#version = :v AND #lastDay >= :today`), links moved only when their key changed (F-08),
//                  `RES#` put when the hash changed with the oldest beyond the newest 9 deleted (F-10), ConditionCheck
//                  `META` of the ADDED pets (F-07) (<= 34 items in practice, never above the 100 of DynamoDB).
//   deleteTripTx   Delete `TRIP#` (`#version = :v`), `TRIPREF#` x n, `RES#` (<= 10), Update `COUNTERS` (<= 23 items).
//   storeEvaluation  the shared "store a result" of the view, the stream and the fan-out (<= 10 items).
// Condition failures are read only through `platform/ddb-errors.ts`. Every attribute name goes through
// `ExpressionAttributeNames`. Logs: ids, codes and counts only (never a trip or pet name).
import { createHash } from 'node:crypto';
import {
  BatchWriteCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import type { Overall } from '@truffe-pet-health/shared/api/travel';
import { COUNTERS, ATTR, gsi2, keys, lsi1, pk } from '@truffe-pet-health/shared/model/keys';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { isTransactionCanceled, retryBackoff, TRANSACTION_ATTEMPTS } from '../pets/common.ts';
import {
  cancellationReasons,
  hasRetryableCancellation,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { LimitReachedError, NotFoundError, ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import type { ResultCore } from './hash.ts';
import { getTrip, type TripItem } from './repository.ts';

export type TransactItem = NonNullable<TransactWriteCommandInput['TransactItems']>[number];
export type Trigger = 'create' | 'update' | 'view' | 'pet_change' | 'rules_published';

/** Results kept per trip, and how many survive a new one (F-10). */
const KEEP_BEFORE_ADD = TRAVEL_LIMITS.resultsKept - 1;
/** Stale results deleted inside one transaction (F-10); a drift beyond it is healed with a BatchWriteItem. */
const STALE_IN_TX = 3;
const ALL_OLD = 'ALL_OLD' as const;
/** Marshalled-size guard of a `RES#` item (data-model section 6): above it the `params` of `pass` items are dropped. */
const RESULT_SIZE_GUARD = 100 * 1024;

// ---------------------------------------------------------------------------
// Transaction runner
// ---------------------------------------------------------------------------

const jsonOf = (value: unknown): string =>
  JSON.stringify(value, (_k, v: unknown) =>
    v instanceof Set ? [...(v as Set<unknown>)].sort() : v,
  );

/** `ClientRequestToken` (1 to 36 characters): a digest of the built request. */
export const requestToken = (items: readonly TransactItem[]): string =>
  createHash('sha256').update(jsonOf(items)).digest('hex').slice(0, 36);

/**
 * `TransactWriteItems` with a `ClientRequestToken`, retrying (bounded, jittered) only conflicts and throttles; a
 * condition failure is rethrown untouched for the caller to read through `ddb-errors.ts`.
 */
export async function transactWrite(items: TransactItem[]): Promise<void> {
  const token = requestToken(items);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getDocClient().send(
        new TransactWriteCommand({ TransactItems: items, ClientRequestToken: token }),
      );
      return;
    } catch (err) {
      if (!isTransactionCanceled(err) || !hasRetryableCancellation(err)) throw err;
      if (attempt >= TRANSACTION_ATTEMPTS) throw new ServiceUnavailableError({ cause: err });
      await retryBackoff(attempt);
    }
  }
}

const failed = (reasons: ReturnType<typeof cancellationReasons>, index: number): boolean =>
  reasons[index]?.code === 'ConditionalCheckFailed';

// ---------------------------------------------------------------------------
// Item builders
// ---------------------------------------------------------------------------

/** The stored fields of a trip (data-model 2.1). */
export interface TripFields {
  name: string;
  petIds: string[];
  origin: string;
  destination: string;
  directFromOrigin: boolean;
  entryDate: string;
  entryTime: string | null;
  entryZone: string;
  entryAtUtc: string;
  returnDate: string | null;
}

export const lastDayOf = (f: Pick<TripFields, 'entryDate' | 'returnDate'>): string =>
  f.returnDate ?? f.entryDate;

/** The `TripFields` of a stored trip item. */
export function fieldsOf(trip: TripItem): TripFields {
  return {
    name: String(trip.name),
    petIds: (trip.petIds as string[] | undefined) ?? [],
    origin: String(trip.origin),
    destination: String(trip.destination),
    directFromOrigin: trip.directFromOrigin !== false,
    entryDate: String(trip.entryDate),
    entryTime: typeof trip.entryTime === 'string' ? trip.entryTime : null,
    entryZone: String(trip.entryZone),
    entryAtUtc: String(trip.entryAtUtc),
    returnDate: typeof trip.returnDate === 'string' ? trip.returnDate : null,
  };
}

/** LSI1 and GSI2 keys, always derived from the current `lastDay`, `entryAtUtc`, owner and trip id (invariant 2). */
export const indexKeysOf = (
  sub: string,
  tripId: string,
  f: TripFields,
): { LSI1SK: string; GSI2PK: string; GSI2SK: string } => ({
  ...lsi1.tripByLastDay(lastDayOf(f), tripId),
  ...gsi2.tripMonth(lastDayOf(f), f.entryAtUtc, sub, tripId),
});

export const petOverallOf = (core: ResultCore): Record<string, Overall> =>
  Object.fromEntries(core.pets.map((p) => [p.petId, p.overall]));

/** The `latest` summary of a stored result (data-model 2.1). */
export interface StoredLatest {
  evaluatedAt: string;
  overall: Overall;
  reason: ResultCore['reason'];
  rulesPack: string | null;
  rulesVersion: string | null;
  selection: string | null;
  stale: boolean;
  resultHash: string;
  petOverall: Record<string, Overall>;
}
export const latestOf = (
  core: ResultCore,
  resultHash: string,
  evaluatedAt: string,
): StoredLatest => ({
  evaluatedAt,
  overall: core.overall,
  reason: core.reason,
  rulesPack: core.rules?.packId ?? null,
  rulesVersion: core.rules?.version ?? null,
  selection: core.rules?.selection ?? null,
  stale: core.rules?.stale ?? false,
  resultHash,
  petOverall: petOverallOf(core),
});

export interface DefaultReminderRef {
  petId: string;
  seriesId: string;
  entryDate: string;
  deleted?: true;
}

export function buildTripItem(args: {
  sub: string;
  tripId: string;
  fields: TripFields;
  latest: ReturnType<typeof latestOf>;
  requestHash: string;
  defaultReminder?: DefaultReminderRef | undefined;
  now: Date;
}): TripItem {
  const { sub, tripId, fields: f } = args;
  const nowIso = args.now.toISOString();
  return {
    ...keys.travelPlan(sub, tripId),
    [ATTR.ENTITY_TYPE]: 'TravelPlan',
    ...indexKeysOf(sub, tripId, f),
    ownerId: sub,
    tripId,
    ...f,
    lastDay: lastDayOf(f),
    latest: args.latest,
    ...(args.defaultReminder === undefined ? {} : { defaultReminder: args.defaultReminder }),
    requestHash: args.requestHash,
    [ATTR.CREATED_AT]: nowIso,
    [ATTR.UPDATED_AT]: nowIso,
    [ATTR.VERSION]: 1,
  };
}

const trimmed = (core: ResultCore): ResultCore => {
  const strip = <T extends { status: string; params: unknown }>(i: T): T =>
    i.status === 'pass' ? { ...i, params: {} } : i;
  return {
    ...core,
    tripItems: core.tripItems.map(strip),
    pets: core.pets.map((p) => ({ ...p, items: p.items.map(strip) })),
  };
};

export function buildResultItem(args: {
  sub: string;
  tripId: string;
  evaluatedAt: string;
  trigger: Trigger;
  core: ResultCore;
  resultHash: string;
}): PlainItem {
  const make = (core: ResultCore): PlainItem => ({
    ...keys.checkResult(args.sub, args.tripId, args.evaluatedAt),
    [ATTR.ENTITY_TYPE]: 'CheckResult',
    ownerId: args.sub,
    tripId: args.tripId,
    evaluatedAt: args.evaluatedAt,
    trigger: args.trigger,
    engineVersion: core.engineVersion,
    rules: core.rules,
    overall: core.overall,
    reason: core.reason,
    entry: core.entry,
    tripItems: core.tripItems,
    pets: core.pets,
    nationalNoteIds: core.nationalNoteIds,
    resultHash: args.resultHash,
  });
  const item = make(args.core);
  if (Buffer.byteLength(jsonOf(item), 'utf8') <= RESULT_SIZE_GUARD) return item;
  logger.warn('CheckResultTrimmed', { event: 'CheckResultTrimmed', tripId: args.tripId });
  return make(trimmed(args.core));
}

export const buildLinkItem = (
  sub: string,
  petId: string,
  lastDay: string,
  tripId: string,
  createdAt: string,
): PlainItem => ({
  ...keys.petTripLink(petId, lastDay, tripId),
  [ATTR.ENTITY_TYPE]: 'PetTripLink',
  ownerId: sub,
  tripId,
  lastDay,
  [ATTR.CREATED_AT]: createdAt,
});

// ---------------------------------------------------------------------------
// Result keys (AP-77, AP-78; F-10)
// ---------------------------------------------------------------------------

const MAX_KEY_PAGES = 5;

/** The `SK` of every stored result of a trip, **strongly consistent**, newest first. */
export async function readResultKeys(sub: string, tripId: string): Promise<string[]> {
  const base = keys.travelPlan(sub, tripId);
  const out: string[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_KEY_PAGES; page += 1) {
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ProjectionExpression: '#sk',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: { ':pk': base.PK, ':prefix': `${base.SK}#RES#` },
        ConsistentRead: true,
        ScanIndexForward: false,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    out.push(...(res.Items ?? []).map((i) => String(i.SK)));
    startKey = res.LastEvaluatedKey;
    if (startKey === undefined) return out;
  }
  throw new ServiceUnavailableError();
}

/** Result keys to delete when one result is added: everything beyond the newest 9, oldest first. */
const staleOf = (resultKeys: readonly string[]): string[] =>
  resultKeys.slice(KEEP_BEFORE_ADD).reverse();

/** Best-effort `BatchWriteItem` delete of result keys that did not fit in a transaction (a drift, never expected). */
async function deleteResultKeys(sub: string, skList: readonly string[]): Promise<void> {
  for (let i = 0; i < skList.length; i += 25) {
    try {
      await getDocClient().send(
        new BatchWriteCommand({
          RequestItems: {
            [mainTableName()]: skList
              .slice(i, i + 25)
              .map((SK) => ({ DeleteRequest: { Key: { PK: pk.user(sub), SK } } })),
          },
        }),
      );
    } catch (err) {
      logger.warn('TripResultCleanupFailed', {
        event: 'TripResultCleanupFailed',
        errorName: err instanceof Error ? err.name : 'unknown',
      });
      return;
    }
  }
}

const deleteResultItem = (sub: string, sk: string): TransactItem => ({
  Delete: { TableName: mainTableName(), Key: { PK: pk.user(sub), SK: sk } },
});

const petCheck = (sub: string, petId: string): TransactItem => ({
  ConditionCheck: {
    TableName: mainTableName(),
    Key: keys.pet(petId),
    ConditionExpression: '#ownerId = :sub AND #status <> :deleting',
    ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
    ExpressionAttributeValues: { ':sub': sub, ':deleting': 'deleting' },
    ReturnValuesOnConditionCheckFailure: ALL_OLD,
  },
});

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export type CreateOutcome =
  { status: 'created'; trip: TripItem } | { status: 'exists'; item: PlainItem | undefined };

/**
 * Create transaction (data-model 3). `exists`: the `TRIP#` put lost (replay or key reuse: the caller compares
 * `requestHash`). `LimitReachedError` when `tripCount` is at the cap, `NotFoundError` when a pet is gone, not the
 * caller's or being deleted.
 */
export async function createTripTx(args: {
  sub: string;
  trip: TripItem;
  result: PlainItem;
  now: Date;
}): Promise<CreateOutcome> {
  const { sub, trip, result } = args;
  const table = mainTableName();
  const tripId = String(trip.tripId);
  const petIds = trip.petIds as string[];
  const lastDay = String(trip.lastDay);
  const nowIso = args.now.toISOString();
  const items: TransactItem[] = [
    {
      Put: {
        TableName: table,
        Item: trip,
        ConditionExpression: 'attribute_not_exists(PK)',
        ReturnValuesOnConditionCheckFailure: ALL_OLD,
      },
    },
    ...petIds.map((petId): TransactItem => ({
      Put: {
        TableName: table,
        Item: buildLinkItem(sub, petId, lastDay, tripId, nowIso),
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    })),
    {
      Put: { TableName: table, Item: result, ConditionExpression: 'attribute_not_exists(PK)' },
    },
    {
      Update: {
        TableName: table,
        Key: keys.userCounters(sub),
        UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #tc :one',
        ConditionExpression: 'attribute_not_exists(#tc) OR #tc < :max',
        ExpressionAttributeNames: { '#et': ATTR.ENTITY_TYPE, '#tc': COUNTERS.tripCount },
        ExpressionAttributeValues: {
          ':et': 'UserCounters',
          ':one': 1,
          ':max': TRAVEL_LIMITS.tripsPerAccount,
        },
        ReturnValuesOnConditionCheckFailure: ALL_OLD,
      },
    },
    ...petIds.map((petId) => petCheck(sub, petId)),
  ];
  const countersIndex = petIds.length + 2;
  try {
    await transactWrite(items);
    return { status: 'created', trip };
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (failed(reasons, 0)) return { status: 'exists', item: reasons[0]?.item };
    if (reasons.some((_r, i) => i > countersIndex && failed(reasons, i))) {
      throw new NotFoundError({ cause: err });
    }
    if (failed(reasons, countersIndex)) {
      throw new LimitReachedError({
        details: { limit: 'trips', max: TRAVEL_LIMITS.tripsPerAccount },
        cause: err,
      });
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

/** Typed failures of the trip's own condition (the route maps them to 404, 409 `VERSION_CONFLICT`, `trip_past`). */
export class TripWriteError extends Error {
  constructor(
    readonly kind: 'gone' | 'version' | 'past',
    readonly current?: PlainItem,
  ) {
    super(`trip write: ${kind}`);
    this.name = 'TripWriteError';
  }
}

export interface UpdateTripArgs {
  sub: string;
  /** The stored trip as read (SC). */
  stored: TripItem;
  fields: TripFields;
  /** The new `RES#` and `latest` when the hash changed; `undefined` keeps both. */
  result?: { item: PlainItem; latest: ReturnType<typeof latestOf> } | undefined;
  /** The `defaultReminder` attribute after the update (`field` undefined = REMOVE); omit to leave it (CL-20). */
  defaultReminder?: { field: DefaultReminderRef | undefined } | undefined;
  /** Owner's today: an upcoming trip only (`#lastDay >= :today`). */
  today: string;
  now: Date;
  /** Internal: how many times the `RES#` key was moved 1 ms (CR-04). */
  resultBumps?: number;
}

/** The same update with the new result 1 ms later (CR-04). */
function bumpResult(args: UpdateTripArgs): UpdateTripArgs {
  const result = args.result!;
  const at = new Date(Date.parse(result.latest.evaluatedAt) + 1).toISOString();
  return {
    ...args,
    resultBumps: (args.resultBumps ?? 0) + 1,
    result: {
      item: {
        ...result.item,
        ...keys.checkResult(args.sub, String(args.stored.tripId), at),
        evaluatedAt: at,
      },
      latest: { ...result.latest, evaluatedAt: at },
    },
  };
}

/** The trip after an update (in memory, for the answer). */
export function updatedTrip(args: UpdateTripArgs): TripItem {
  const { sub, stored, fields } = args;
  const tripId = String(stored.tripId);
  const { defaultReminder: _old, ...rest } = stored;
  const reminder =
    args.defaultReminder === undefined ? stored.defaultReminder : args.defaultReminder.field;
  return {
    ...(args.defaultReminder === undefined ? stored : rest),
    ...(args.defaultReminder !== undefined && reminder !== undefined
      ? { defaultReminder: reminder }
      : {}),
    ...fields,
    ...indexKeysOf(sub, tripId, fields),
    lastDay: lastDayOf(fields),
    ...(args.result === undefined ? {} : { latest: args.result.latest }),
    [ATTR.UPDATED_AT]: args.now.toISOString(),
    [ATTR.VERSION]: Number(stored.version) + 1,
  };
}

export async function updateTripTx(args: UpdateTripArgs): Promise<TripItem> {
  const { sub, stored, fields } = args;
  const table = mainTableName();
  const tripId = String(stored.tripId);
  const nowIso = args.now.toISOString();
  const next = updatedTrip(args);
  const oldPets = (stored.petIds as string[] | undefined) ?? [];
  const oldLastDay = String(stored.lastDay);
  const newLastDay = lastDayOf(fields);

  const names: Record<string, string> = {
    '#version': ATTR.VERSION,
    '#lastDay': 'lastDay',
  };
  const values: Record<string, unknown> = {
    ':v': Number(stored.version),
    ':next': Number(stored.version) + 1,
    ':today': args.today,
  };
  const sets = ['#version = :next'];
  const removes: string[] = [];
  let n = 0;
  const setAttr = (attr: string, value: unknown): void => {
    names[`#f${n}`] = attr;
    values[`:f${n}`] = value;
    sets.push(`#f${n} = :f${n}`);
    n += 1;
  };
  for (const attr of [
    'name',
    'petIds',
    'origin',
    'destination',
    'directFromOrigin',
    'entryDate',
    'entryTime',
    'entryZone',
    'entryAtUtc',
    'returnDate',
    'lastDay',
    ATTR.LSI1SK,
    ATTR.GSI2PK,
    ATTR.GSI2SK,
    ATTR.UPDATED_AT,
    ...(args.result === undefined ? [] : ['latest']),
  ]) {
    setAttr(attr, next[attr]);
  }
  if (args.defaultReminder !== undefined) {
    if (args.defaultReminder.field === undefined) {
      names['#dr'] = 'defaultReminder';
      removes.push('#dr');
    } else {
      setAttr('defaultReminder', args.defaultReminder.field);
    }
  }

  const items: TransactItem[] = [
    {
      Update: {
        TableName: table,
        Key: keys.travelPlan(sub, tripId),
        UpdateExpression: `SET ${sets.join(', ')}${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`,
        ConditionExpression: '#version = :v AND #lastDay >= :today',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValuesOnConditionCheckFailure: ALL_OLD,
      },
    },
  ];
  // F-08: per pet, equal old and new keys give no operation; else delete the old key and put the new one.
  for (const petId of new Set([...oldPets, ...fields.petIds])) {
    const was = oldPets.includes(petId);
    const is = fields.petIds.includes(petId);
    if (was && is && oldLastDay === newLastDay) continue;
    if (was) {
      items.push({
        Delete: { TableName: table, Key: keys.petTripLink(petId, oldLastDay, tripId) },
      });
    }
    if (is) {
      items.push({
        Put: {
          TableName: table,
          Item: buildLinkItem(sub, petId, newLastDay, tripId, nowIso),
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      });
    }
  }
  let overflow: string[] = [];
  let resultIndex: number | undefined;
  if (args.result !== undefined) {
    resultIndex = items.length;
    items.push({
      Put: {
        TableName: table,
        Item: args.result.item,
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    });
    const stale = staleOf(await readResultKeys(sub, tripId));
    items.push(...stale.slice(0, STALE_IN_TX).map((sk) => deleteResultItem(sub, sk)));
    overflow = stale.slice(STALE_IN_TX);
  }
  const checksFrom = items.length;
  for (const petId of fields.petIds.filter((p) => !oldPets.includes(p))) {
    items.push(petCheck(sub, petId)); // F-07
  }

  try {
    await transactWrite(items);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (failed(reasons, 0)) {
      const current = reasons[0]?.item;
      if (current === undefined) throw new TripWriteError('gone');
      if (Number(current.version) !== Number(stored.version)) {
        throw new TripWriteError('version', current);
      }
      throw new TripWriteError('past', current);
    }
    if (reasons.some((_r, i) => i >= checksFrom && failed(reasons, i)))
      throw new NotFoundError({ cause: err });
    // CR-04: the `RES#` key of this instant exists (same millisecond): retry 1 ms later, never a 404 or a 500.
    if (resultIndex !== undefined && failed(reasons, resultIndex)) {
      if (args.result !== undefined && (args.resultBumps ?? 0) < RESULT_KEY_BUMPS) {
        return updateTripTx(bumpResult(args));
      }
      throw new TripWriteError('version', undefined);
    }
    throw err;
  }
  if (overflow.length > 0) await deleteResultKeys(sub, overflow);
  return next;
}

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

/** Delete transaction (data-model 3). The 004 cancel of the trip series is the caller's job, after the commit. */
export async function deleteTripTx(args: { sub: string; stored: TripItem }): Promise<void> {
  const { sub, stored } = args;
  const table = mainTableName();
  const tripId = String(stored.tripId);
  const lastDay = String(stored.lastDay);
  const petIds = (stored.petIds as string[] | undefined) ?? [];
  const resultKeys = await readResultKeys(sub, tripId);
  const inTx = resultKeys.slice(0, TRAVEL_LIMITS.resultsKept);
  const items: TransactItem[] = [
    {
      Delete: {
        TableName: table,
        Key: keys.travelPlan(sub, tripId),
        ConditionExpression: '#version = :v',
        ExpressionAttributeNames: { '#version': ATTR.VERSION },
        ExpressionAttributeValues: { ':v': Number(stored.version) },
        ReturnValuesOnConditionCheckFailure: ALL_OLD,
      },
    },
    ...petIds.map((petId): TransactItem => ({
      Delete: { TableName: table, Key: keys.petTripLink(petId, lastDay, tripId) },
    })),
    ...inTx.map((sk) => deleteResultItem(sub, sk)),
    {
      Update: {
        TableName: table,
        Key: keys.userCounters(sub),
        UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #tc :minus',
        ExpressionAttributeNames: { '#et': ATTR.ENTITY_TYPE, '#tc': COUNTERS.tripCount },
        ExpressionAttributeValues: { ':et': 'UserCounters', ':minus': -1 },
      },
    },
  ];
  try {
    await transactWrite(items);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (failed(reasons, 0)) {
      const current = reasons[0]?.item;
      throw current === undefined
        ? new TripWriteError('gone')
        : new TripWriteError('version', current);
    }
    throw err;
  }
  await deleteResultKeys(sub, resultKeys.slice(TRAVEL_LIMITS.resultsKept));
}

// ---------------------------------------------------------------------------
// Store an evaluation (view, stream, fan-out)
// ---------------------------------------------------------------------------

/** The notification writes of a store (built by `notify.ts`, T017): <= 3 transaction items. */
export interface NotifyItems {
  /** `Put NOTIF#` (`attribute_not_exists(PK)`). */
  notification: TransactItem;
  /** The 004 `COUNTERS` update (`unreadNotifications`, read-before condition, ALL_OLD). */
  counters: TransactItem;
  /** `Put NE#TRIPCHG#` when the 004 email preference is on. */
  entry?: TransactItem | undefined;
}

export interface StoreEvaluationInput {
  sub: string;
  /** The trip as read (SC for the view; the stream and fan-out may pass an EC read: the version condition decides). */
  trip: TripItem;
  core: ResultCore;
  resultHash: string;
  /** Entry zone and instant of this evaluation: rewritten (with the GSI2 key) when they differ from the trip's. */
  entry: { zone: string; at: string };
  trigger: Trigger;
  /** The evaluation instant: the `RES#` sort key and `latest.evaluatedAt` (from stored or event data, not re-read). */
  now: Date;
  /**
   * Builds the notification writes for the trip AS RE-READ on a retry (`trip.latest.overall` is the previous
   * overall) and the `createdAt` to use; `undefined` = no notification (view, owner edits, same overall).
   */
  notify?: ((trip: TripItem, createdAt: Date) => NotifyItems | undefined) | undefined;
}

export type StoreOutcome =
  | { status: 'stored'; trip: TripItem; notified: boolean }
  /** Same hash already stored (nothing written). */
  | { status: 'unchanged'; trip: TripItem }
  /** The trip is gone (deleted, or the account purge ran). */
  | { status: 'gone' }
  /** `PROFILE.status` is not `active` (account closing, F-05). */
  | { status: 'closed' }
  /** Lost the version race twice: the next event or view stores it. */
  | { status: 'conflict' };

/** Millisecond bumps tried when the `RES#` key of the instant already exists (CR-04). */
const RESULT_KEY_BUMPS = 3;

/** The inputs an evaluation depends on (CR-01): pets, route, entry and return, not the name or the versions. */
const sameEvaluatedInputs = (a: TripItem, b: TripItem): boolean => {
  const x = fieldsOf(a);
  const y = fieldsOf(b);
  const pick = (f: TripFields): string =>
    jsonOf([
      f.petIds,
      f.destination,
      f.origin,
      f.entryDate,
      f.entryTime,
      f.returnDate,
      f.directFromOrigin,
    ]);
  return pick(x) === pick(y);
};

const tripHash = (trip: TripItem): string | undefined =>
  (trip.latest as { resultHash?: string } | undefined)?.resultHash;

/** CR2-01: the same stored `latest` (hash and instant, or both absent). */
const sameLatest = (a: TripItem, b: TripItem): boolean => {
  const at = (t: TripItem): string | undefined =>
    (t.latest as { evaluatedAt?: string } | undefined)?.evaluatedAt;
  return tripHash(a) === tripHash(b) && at(a) === at(b);
};

/**
 * Store transaction (data-model 3, CL-12, CL-15, CL-16): Update `TRIP#` (`latest`, `version`, `updatedAt`), ConditionCheck
 * `PROFILE` active (F-05), Put `RES#`, delete the oldest results beyond the newest 9 (F-10), and the optional
 * notification writes. `TRIP#` condition: `#version = :v AND (attribute_not_exists(#latest.#hash) OR #latest.#hash <> :hash)`
 * (F-04). On a `TRIP#` failure: re-read (SC); absent gives `gone`, the same stored hash gives `unchanged`, else one retry
 * with the new version. A `COUNTERS`-only failure retries once with `createdAt` after `notificationsReadBefore` (the
 * 004 rule). `PROFILE` gives `closed`.
 */
export async function storeEvaluation(input: StoreEvaluationInput): Promise<StoreOutcome> {
  const { sub, core, resultHash } = input;
  const table = mainTableName();
  const tripId = String(input.trip.tripId);
  let evaluatedAt = input.now.toISOString();
  let resultItem = buildResultItem({
    sub,
    tripId,
    evaluatedAt,
    trigger: input.trigger,
    core,
    resultHash,
  });
  let latest = latestOf(core, resultHash, evaluatedAt);
  let current = input.trip;
  let createdAt = input.now;
  let versionRetried = false;
  let countersRetried = false;
  let keyBumps = 0;

  for (;;) {
    if (tripHash(current) === resultHash) return { status: 'unchanged', trip: current };
    const version = Number(current.version);
    const resultKeys = await readResultKeys(sub, tripId);
    const stale = staleOf(resultKeys);
    const inTx = stale.slice(0, STALE_IN_TX);
    const entryMoved =
      current.entryAtUtc !== input.entry.at || current.entryZone !== input.entry.zone;
    const fields = fieldsOf(current);
    const newFields: TripFields = {
      ...fields,
      entryZone: input.entry.zone,
      entryAtUtc: input.entry.at,
    };
    const index = indexKeysOf(sub, tripId, newFields);

    const names: Record<string, string> = {
      '#version': ATTR.VERSION,
      '#latest': 'latest',
      '#hash': 'resultHash',
      '#updatedAt': ATTR.UPDATED_AT,
    };
    const values: Record<string, unknown> = {
      ':v': version,
      ':next': version + 1,
      ':hash': resultHash,
      ':latest': latest,
      ':now': evaluatedAt,
    };
    const sets = ['#latest = :latest', '#updatedAt = :now', '#version = :next'];
    if (entryMoved) {
      Object.assign(names, {
        '#zone': 'entryZone',
        '#at': 'entryAtUtc',
        '#g2sk': ATTR.GSI2SK,
      });
      Object.assign(values, {
        ':zone': input.entry.zone,
        ':at': input.entry.at,
        ':g2sk': index.GSI2SK,
      });
      sets.push('#zone = :zone', '#at = :at', '#g2sk = :g2sk');
    }

    const notify = input.notify?.(current, createdAt);
    const items: TransactItem[] = [
      {
        Update: {
          TableName: table,
          Key: keys.travelPlan(sub, tripId),
          UpdateExpression: `SET ${sets.join(', ')}`,
          ConditionExpression:
            '#version = :v AND (attribute_not_exists(#latest.#hash) OR #latest.#hash <> :hash)',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValuesOnConditionCheckFailure: ALL_OLD,
        },
      },
      {
        ConditionCheck: {
          TableName: table,
          Key: keys.userProfile(sub),
          ConditionExpression: '#status = :active',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':active': 'active' },
          ReturnValuesOnConditionCheckFailure: ALL_OLD,
        },
      },
      {
        Put: {
          TableName: table,
          Item: resultItem,
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      ...inTx.map((sk) => deleteResultItem(sub, sk)),
    ];
    const notifyAt = items.length;
    if (notify !== undefined) {
      items.push(notify.notification, notify.counters);
      if (notify.entry !== undefined) items.push(notify.entry);
    }

    try {
      await transactWrite(items);
      const overflow = stale.slice(STALE_IN_TX);
      if (overflow.length > 0) await deleteResultKeys(sub, overflow);
      const stored: TripItem = {
        ...current,
        latest,
        ...(entryMoved
          ? { entryZone: input.entry.zone, entryAtUtc: input.entry.at, GSI2SK: index.GSI2SK }
          : {}),
        [ATTR.UPDATED_AT]: evaluatedAt,
        [ATTR.VERSION]: version + 1,
      };
      return { status: 'stored', trip: stored, notified: notify !== undefined };
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      if (failed(reasons, 1)) return { status: 'closed' };
      if (failed(reasons, 0)) {
        const fresh = await getTrip(sub, tripId, true);
        if (fresh === undefined) return { status: 'gone' };
        if (tripHash(fresh) === resultHash) return { status: 'unchanged', trip: fresh };
        // CR-01: the evaluation was made from `input.trip`; a changed input makes it stale, so nothing is written.
        if (!sameEvaluatedInputs(input.trip, fresh)) return { status: 'conflict' };
        // CR2-01: a result stored meanwhile (stream, fan-out) is newer than the one this evaluation was based on.
        if (!sameLatest(input.trip, fresh)) return { status: 'conflict' };
        if (versionRetried) return { status: 'conflict' };
        versionRetried = true;
        current = fresh;
        continue;
      }
      // CR-04: the `RES#` key of this instant exists (same millisecond): move the evaluation 1 ms on and retry.
      if (failed(reasons, 2) && keyBumps < RESULT_KEY_BUMPS) {
        keyBumps += 1;
        const bumped = new Date(Date.parse(evaluatedAt) + 1);
        evaluatedAt = bumped.toISOString();
        resultItem = buildResultItem({
          sub,
          tripId,
          evaluatedAt,
          trigger: input.trigger,
          core,
          resultHash,
        });
        latest = latestOf(core, resultHash, evaluatedAt);
        if (bumped.getTime() > createdAt.getTime()) createdAt = bumped;
        continue;
      }
      if (failed(reasons, 2)) return { status: 'conflict' };
      if (notify !== undefined) {
        const countersIndex = notifyAt + 1;
        const others = reasons.some((_r, i) => i !== countersIndex && failed(reasons, i));
        if (failed(reasons, countersIndex) && !others && !countersRetried) {
          countersRetried = true;
          const readBefore = reasons[countersIndex]?.item?.notificationsReadBefore;
          const floor = typeof readBefore === 'string' ? Date.parse(readBefore) + 1 : Number.NaN;
          createdAt = new Date(
            Math.max(createdAt.getTime(), Number.isFinite(floor) ? floor : createdAt.getTime() + 1),
          );
          continue;
        }
        // NOTIF or NE already written by an earlier attempt: the result is stored.
        if (failed(reasons, notifyAt) || failed(reasons, notifyAt + 2)) {
          const fresh = await getTrip(sub, tripId, true);
          return fresh === undefined ? { status: 'gone' } : { status: 'unchanged', trip: fresh };
        }
      }
      throw err;
    }
  }
}
