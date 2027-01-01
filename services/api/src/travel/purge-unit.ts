// Pet purge unit `trips` (010, CL-26, data-model AP-87, section 3 "Purge unit step", T002 F-11) [FR-164] [NFR-019] [NFR-020].
// Runs inside the 003 `pet-purge` state machine BEFORE the `partition` unit, so the `TRIPREF#` links of the pet still exist.
// For every link (`Query PK=PET#<petId>, begins_with(SK, 'TRIPREF#')`, strongly consistent, ALWAYS from the start: a link
// that was processed is gone, so the query itself is the cursor and a retry never repeats work):
//   (a) the trip or the pet in `petIds` is missing (account purge ran, a retried step): only the link is deleted;
//   (b) other pets remain: TransactWriteItems [Update `TRIP#` `petIds` without the pet, `REMOVE latest.petOverall.<pet>`,
//       `REMOVE defaultReminder` when anchored on the pet, `version + 1`, Delete `TRIPREF#`], `#version = :v AND
//       contains(#petIds, :petId)`;
//   (c) last pet: TransactWriteItems [Delete `TRIP#`, Delete `TRIPREF#`, Update `COUNTERS` `ADD tripCount -1`, Delete every
//       `RES#` (<= 10, keys read SC)] in ONE transaction (<= 13 items, F-11: results deleted afterwards would be orphaned
//       by a crash because the link that finds them is gone). Surplus results beyond 10 (a drift) go first, by batch.
// No 004 cancel is needed (F-11, data-model section 3): the series of a removed pet lived in its own partition, which the
// `partition` unit purges; a one-pet trip's series were all of that pet.
// A lost version condition re-reads the trip and retries (bounded). Stops after the budget of the purge context.
// Registered explicitly (`sideEffects: false` bundles): `registerTripsPurgeUnit(registerPetPurgeUnit)` is called by
// `pets/pet-purge-worker.ts` at module load and returns the bundle marker. Logs ids and counts only.
import { BatchWriteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { keys, pk, SK_PREFIX } from '@truffe-pet-health/shared/model/keys';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { isTransactionCanceled, transact } from '../pets/common.ts';
import type {
  PetPurgeEvent,
  PetPurgeResult,
  PetPurgeUnitHandler,
} from '../pets/pet-purge-worker.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { expired, type PurgeCtx } from '../platform/partition-purge.ts';
import { getTrip, type TripItem } from './repository.ts';

export const TRIPS_PURGE_UNIT_MARKER = 'travel.pet-purge-unit';
/** Links read per page; every processed link is removed, so the next query starts from the first remaining one. */
const PAGE_SIZE = 10;
/** Version conflicts tolerated per link before the unit fails (the state machine retries the task). */
const MAX_ATTEMPTS = 5;
const MORE: PetPurgeResult = { done: false, cursor: Buffer.from('more').toString('base64url') };

interface Key {
  PK: string;
  SK: string;
}

const linkTripId = (link: Key): string | undefined => link.SK.split('#')[2];

const conflicted = (err: unknown): boolean =>
  isTransactionCanceled(err) &&
  cancellationReasons(err).some((r) => r.code === 'ConditionalCheckFailed');

const OVERALL_RANK: Record<string, number> = {
  pass: 0,
  not_covered: 1,
  action_needed: 2,
  cannot_determine: 3,
  fail: 4,
};
/** Worst status (fail > cannot_determine > action_needed > pass, as the engine's `worstStatus`). */
const worstOverall = (statuses: readonly unknown[]): unknown =>
  statuses.reduce<unknown>(
    (worst, s) => ((OVERALL_RANK[String(s)] ?? 0) > (OVERALL_RANK[String(worst)] ?? 0) ? s : worst),
    statuses[0],
  );

/** The `RES#` keys of the trip, read strongly consistent (all pages: normally <= 10). */
async function resultKeys(sub: string, tripId: string): Promise<Key[]> {
  const found: Key[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ProjectionExpression: '#pk, #sk',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: {
          ':pk': pk.user(sub),
          ':prefix': `${keys.travelPlan(sub, tripId).SK}#RES#`,
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) found.push({ PK: String(item.PK), SK: String(item.SK) });
    startKey = out.LastEvaluatedKey;
  } while (startKey !== undefined);
  return found;
}

/** Deletes keys by batches of 25, retrying the unprocessed ones a bounded number of times. */
async function batchDelete(list: Key[]): Promise<void> {
  for (let i = 0; i < list.length; i += 25) {
    let pending: Record<string, unknown>[] = list
      .slice(i, i + 25)
      .map((Key) => ({ DeleteRequest: { Key } }));
    for (let attempt = 0; pending.length > 0; attempt += 1) {
      if (attempt >= MAX_ATTEMPTS) throw new ServiceUnavailableError();
      const out = await getDocClient().send(
        new BatchWriteCommand({
          RequestItems: {
            [mainTableName()]: pending,
          },
        }),
      );
      pending = out?.UnprocessedItems?.[mainTableName()] ?? [];
    }
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** One link. Returns the number of items removed. Retries on a lost condition (the trip changed under us). */
async function purgeLink(sub: string, petId: string, link: Key): Promise<number> {
  const tripId = linkTripId(link);
  for (let attempt = 1; ; attempt += 1) {
    const trip: TripItem | undefined =
      tripId === undefined ? undefined : await getTrip(sub, tripId);
    const petIds = Array.isArray(trip?.petIds) ? (trip.petIds as string[]) : [];
    try {
      if (tripId === undefined || trip === undefined || !petIds.includes(petId)) {
        await transact([{ Delete: { TableName: mainTableName(), Key: link } }]);
        return 1;
      }
      const version = Number(trip.version);
      const condition = {
        ConditionExpression: '#version = :v AND contains(#petIds, :petId)',
        ExpressionAttributeValues: { ':v': version, ':petId': petId } as Record<string, unknown>,
      };
      const tripKey = keys.travelPlan(sub, tripId);
      const remaining = petIds.filter((id) => id !== petId);
      if (remaining.length > 0) {
        const names: Record<string, string> = {
          '#version': 'version',
          '#petIds': 'petIds',
          '#updatedAt': 'updatedAt',
        };
        const removes: string[] = [];
        const extraSets: string[] = [];
        const extraValues: Record<string, unknown> = {};
        if (isRecord(trip.latest) && isRecord(trip.latest.petOverall)) {
          names['#latest'] = 'latest';
          names['#po'] = 'petOverall';
          names['#pid'] = petId;
          removes.push('#latest.#po.#pid');
          // CR-09: `latest.overall` must not carry the purged pet. It becomes the worst of the remaining pets, and the
          // hash is removed so the next view or stream event stores a full re-evaluation (trip-level items included).
          // The `RES#` history keeps the purged pet's id until the 10-result window rotates it out (documented residual).
          const rest = Object.entries(trip.latest.petOverall)
            .filter(([id]) => id !== petId)
            .map(([, overall]) => overall);
          if (rest.length > 0) {
            names['#overall'] = 'overall';
            extraSets.push('#latest.#overall = :overall');
            extraValues[':overall'] = worstOverall(rest);
          }
          names['#hash'] = 'resultHash';
          removes.push('#latest.#hash');
        }
        if (isRecord(trip.defaultReminder) && trip.defaultReminder.petId === petId) {
          names['#dr'] = 'defaultReminder';
          removes.push('#dr');
        }
        await transact([
          {
            Update: {
              TableName: mainTableName(),
              Key: tripKey,
              UpdateExpression: `SET #petIds = :remaining, #updatedAt = :now, #version = #version + :one${
                extraSets.length > 0 ? `, ${extraSets.join(', ')}` : ''
              }${removes.length > 0 ? ` REMOVE ${removes.join(', ')}` : ''}`,
              ConditionExpression: condition.ConditionExpression,
              ExpressionAttributeNames: names,
              ExpressionAttributeValues: {
                ...condition.ExpressionAttributeValues,
                ...extraValues,
                ':remaining': remaining,
                ':now': new Date().toISOString(),
                ':one': 1,
              },
            },
          },
          { Delete: { TableName: mainTableName(), Key: link } },
        ]);
        return 2;
      }
      // Last pet: the trip, its link, the counter and every result in one transaction (F-11).
      let results = await resultKeys(sub, tripId);
      const limit = TRAVEL_LIMITS.resultsKept;
      if (results.length > limit) {
        await batchDelete(results.slice(0, results.length - limit));
        results = results.slice(results.length - limit);
      }
      await transact([
        {
          Delete: {
            TableName: mainTableName(),
            Key: tripKey,
            ConditionExpression: condition.ConditionExpression,
            ExpressionAttributeNames: { '#version': 'version', '#petIds': 'petIds' },
            ExpressionAttributeValues: condition.ExpressionAttributeValues,
          },
        },
        { Delete: { TableName: mainTableName(), Key: link } },
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.userCounters(sub),
            UpdateExpression: 'ADD #tc :minus',
            ExpressionAttributeNames: { '#tc': 'tripCount' },
            ExpressionAttributeValues: { ':minus': -1 },
          },
        },
        ...results.map((Key) => ({ Delete: { TableName: mainTableName(), Key } })),
      ]);
      return 3 + results.length;
    } catch (err) {
      if (conflicted(err) && attempt < MAX_ATTEMPTS) continue;
      throw err;
    }
  }
}

/** The `trips` unit handler (AP-87). Idempotent: a second run finds no link and writes nothing. */
export const purgeTripsUnit: PetPurgeUnitHandler = async (
  ctx: PurgeCtx,
  event: PetPurgeEvent,
): Promise<PetPurgeResult> => {
  for (;;) {
    if (expired(ctx)) return MORE;
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ProjectionExpression: '#pk, #sk',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: { ':pk': pk.pet(event.petId), ':prefix': SK_PREFIX.tripLink },
        ConsistentRead: true,
        Limit: PAGE_SIZE,
      }),
    );
    const links = (page?.Items ?? []).map((i) => ({ PK: String(i.PK), SK: String(i.SK) }));
    if (links.length === 0) return { done: true };
    for (const link of links) {
      if (expired(ctx)) return MORE;
      ctx.deleted += await purgeLink(event.sub, event.petId, link);
    }
  }
};

/**
 * Registers the `trips` unit through the 003 `registerPetPurgeUnit` (passed in: no import cycle with the worker).
 * Called explicitly by `pets/pet-purge-worker.ts` at module load; returns the bundle marker asserted by `check-bundles`.
 */
export function registerTripsPurgeUnit(
  register: (unit: 'trips', handler: PetPurgeUnitHandler) => () => void,
): string {
  register('trips', purgeTripsUnit);
  return TRIPS_PURGE_UNIT_MARKER;
}
