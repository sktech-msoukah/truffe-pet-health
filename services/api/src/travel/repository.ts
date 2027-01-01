// Trip reads (spec 010 CL-15, CL-19; data-model 010 AP-33, AP-76, AP-79, T002 F-13) [FR-164] [NFR-004]. Read-only, no
// `Scan`. Every attribute name of every expression goes through `ExpressionAttributeNames`. Writes live in `write.ts`.
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { MAIN_INDEX, keys, pk } from '@truffe-pet-health/shared/model/keys';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { addDays } from '@truffe-pet-health/shared/time/zone';
import { toUtcIso } from '@truffe-pet-health/shared/time/instant';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';

export type TripItem = Record<string, unknown>;
export type ResultItem = Record<string, unknown>;

/** The account cap is 100 trips (CL-02): more than a few pages of one partition is a bug, not data. */
const MAX_LIST_PAGES = 10;

/** AP-76: `GetItem USER#<sub>/TRIP#<tripId>`, SC by default. */
export async function getTrip(
  sub: string,
  tripId: string,
  consistent = true,
): Promise<TripItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.travelPlan(sub, tripId),
      ConsistentRead: consistent,
    }),
  );
  return out.Item;
}

/**
 * AP-33 upcoming: `LSI1SK BETWEEN TRIP#<today> AND TRIP#~` (the `lastDay` is today or later), all pages (<= 100
 * trips), sorted by entry instant (`entryAtUtc`, then trip id) in memory. EC.
 */
export async function queryUpcomingTrips(sub: string, today: string): Promise<TripItem[]> {
  const items: TripItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI1,
        KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'LSI1SK' },
        ExpressionAttributeValues: {
          ':pk': pk.user(sub),
          ':from': `TRIP#${today}`,
          ':to': 'TRIP#~',
        },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) {
      return items.sort(
        (a, b) =>
          String(a.entryAtUtc).localeCompare(String(b.entryAtUtc)) ||
          String(a.tripId).localeCompare(String(b.tripId)),
      );
    }
  }
  throw new ServiceUnavailableError();
}

export interface PastTripsPage {
  items: TripItem[];
  /** The raw `LastEvaluatedKey`: the route signs it into the opaque cursor. */
  lastEvaluatedKey: Record<string, unknown> | undefined;
}

/** AP-33 past: `lastDay < today`, newest first, `Limit 20` (page size). EC. */
export async function queryPastTrips(
  sub: string,
  today: string,
  startKey?: Record<string, unknown>,
  limit: number = TRAVEL_LIMITS.listPageSize,
): Promise<PastTripsPage> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.LSI1,
      KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
      ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'LSI1SK' },
      ExpressionAttributeValues: {
        ':pk': pk.user(sub),
        ':from': 'TRIP#0000',
        ':to': `TRIP#${addDays(today, -1)}#~`,
      },
      ScanIndexForward: false,
      Limit: limit,
      ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
    }),
  );
  return { items: out.Items ?? [], lastEvaluatedKey: out.LastEvaluatedKey };
}

const resultPrefix = (sub: string, tripId: string): string =>
  `${keys.travelPlan(sub, tripId).SK}#RES#`;

/**
 * AP-79: the stored results of a trip, newest first, at most `resultsKept` (10). EC.
 * `before` (an instant with an offset, CR-10) is the `evaluatedAt` of the oldest result the client already has: the
 * query is `SK BETWEEN TRIP#<id>#RES# AND TRIP#<id>#RES#<before>` with `Limit 11` and the item equal to `before` is
 * dropped in code (F-13). A bare `SK <` would run past the results into `TRIP#<id>` and other trips.
 */
export async function queryResultsHistory(
  sub: string,
  tripId: string,
  before?: string,
): Promise<ResultItem[]> {
  const prefix = resultPrefix(sub, tripId);
  const kept = TRAVEL_LIMITS.resultsKept;
  const beforeUtc = before === undefined ? undefined : toUtcIso(before);
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression:
        beforeUtc === undefined
          ? '#pk = :pk AND begins_with(#sk, :prefix)'
          : '#pk = :pk AND #sk BETWEEN :from AND :to',
      ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
      ExpressionAttributeValues: {
        ':pk': keys.travelPlan(sub, tripId).PK,
        ...(beforeUtc === undefined
          ? { ':prefix': prefix }
          : { ':from': prefix, ':to': `${prefix}${beforeUtc}` }),
      },
      ScanIndexForward: false,
      Limit: beforeUtc === undefined ? kept : kept + 1,
    }),
  );
  const items = out.Items ?? [];
  const dropped =
    beforeUtc === undefined ? items : items.filter((i) => i.SK !== `${prefix}${beforeUtc}`);
  return dropped.slice(0, kept);
}

/** AP-80 first half: the newest stored result (AP-79 `Limit 1`), `undefined` when none. */
export async function getLatestResult(
  sub: string,
  tripId: string,
): Promise<ResultItem | undefined> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
      ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
      ExpressionAttributeValues: {
        ':pk': keys.travelPlan(sub, tripId).PK,
        ':prefix': resultPrefix(sub, tripId),
      },
      ScanIndexForward: false,
      Limit: 1,
    }),
  );
  return out.Items?.[0];
}
