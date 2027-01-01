// `UserCounters` conditional markers of 011 (data-model 011 section 2.2; T003 F-03) [US-070] [FR-206] [NFR-021].
// A marker is evaluated before its counters: the counters are returned only when this call set the marker, so a redelivered
// record counts once (invariant 2). A failed condition is not an error ("already counted", "user verified before collection",
// "user gone"). Every later marker needs `mVerifiedAt`, so it can never recreate a `COUNTERS` item in a purged partition
// (invariant 6). Internal operational metadata only: no id or text reaches a `MetricAggregate` key.
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons, hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { monthOf, type Increment, type MarkerRequest } from './rules.ts';

const DAY_MS = 86_400_000;
/** G1: a first pet within 7 days of verification. */
export const G1_WINDOW_DAYS = 7;
/** G6: a sign-in whose day offset from verification is 23 to 37. */
export const G6_MIN_DAY = 23;
export const G6_MAX_DAY = 37;

const isConditionFailed = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as { name?: unknown }).name === 'ConditionalCheckFailedException';

const ms = (iso: unknown): number | undefined => {
  if (typeof iso !== 'string') return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};

const NAMES = { '#et': 'entityType' } as const;

/** Conditional `SET` of one marker attribute on `COUNTERS`; returns the new item, or `undefined` when the condition failed. */
async function setMarker(
  sub: string,
  attribute: string,
  value: string,
  condition: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.userCounters(sub),
        UpdateExpression: 'SET #et = if_not_exists(#et, :et), #m = :v',
        ConditionExpression: condition,
        ExpressionAttributeNames: { ...NAMES, '#m': attribute, '#verified': 'mVerifiedAt' },
        ExpressionAttributeValues: { ':et': 'UserCounters', ':v': value },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return out.Attributes ?? {};
  } catch (err) {
    if (isConditionFailed(err)) return undefined;
    throw err;
  }
}

/** `mVerifiedAt`: `PROFILE` ConditionCheck + `COUNTERS` update in one transaction (F-03). */
async function verified(req: Extract<MarkerRequest, { marker: 'verified' }>): Promise<Increment[]> {
  try {
    await getDocClient().send(
      new TransactWriteCommand({
        TransactItems: [
          {
            ConditionCheck: {
              TableName: mainTableName(),
              Key: keys.userProfile(req.sub),
              ConditionExpression: 'attribute_exists(PK)',
            },
          },
          {
            Update: {
              TableName: mainTableName(),
              Key: keys.userCounters(req.sub),
              UpdateExpression: 'SET #et = if_not_exists(#et, :et), #m = :v',
              ConditionExpression: 'attribute_not_exists(#m)',
              ExpressionAttributeNames: { ...NAMES, '#m': 'mVerifiedAt' },
              ExpressionAttributeValues: { ':et': 'UserCounters', ':v': req.createdAt },
            },
          },
        ],
      }),
    );
  } catch (err) {
    if (hasRetryableCancellation(err)) throw err;
    const reasons = cancellationReasons(err);
    // ConditionCheck failed = user gone; Update failed = already set. Neither is an error.
    if (reasons.some((r) => r.code === 'ConditionalCheckFailed')) return [];
    throw err;
  }
  return [
    { name: 'verified', dim: '_', month: req.eventMonth, delta: 1 },
    { name: 'verifiedUsers', dim: '_', delta: 1 },
  ];
}

async function firstPet(req: Extract<MarkerRequest, { marker: 'firstPet' }>): Promise<Increment[]> {
  const item = await setMarker(
    req.sub,
    'mFirstPetAt',
    req.eventAt,
    'attribute_exists(#verified) AND attribute_not_exists(#m)',
  );
  if (item === undefined) return [];
  const out: Increment[] = [{ name: 'firstPetUsers', dim: '_', delta: 1 }];
  const verifiedAt = ms(item.mVerifiedAt);
  const at = ms(req.eventAt);
  const cohort = monthOf(typeof item.mVerifiedAt === 'string' ? item.mVerifiedAt : undefined);
  if (
    verifiedAt !== undefined &&
    at !== undefined &&
    cohort !== undefined &&
    at - verifiedAt <= G1_WINDOW_DAYS * DAY_MS
  ) {
    out.push({ name: 'g1Activated', dim: cohort, month: cohort, delta: 1 });
  }
  return out;
}

async function firstTrip(
  req: Extract<MarkerRequest, { marker: 'firstTrip' }>,
): Promise<Increment[]> {
  const item = await setMarker(
    req.sub,
    'mFirstTripAt',
    req.eventAt,
    'attribute_exists(#verified) AND attribute_not_exists(#m)',
  );
  return item === undefined ? [] : [{ name: 'usersWithTrip', dim: '_', delta: 1 }];
}

/** G6: reads `COUNTERS` (EC, projection) on a changed `lastSignInAt`; the marker is written only inside the 23-37 day window. */
async function retained30(
  req: Extract<MarkerRequest, { marker: 'retained30' }>,
): Promise<Increment[]> {
  const got = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userCounters(req.sub),
      ProjectionExpression: '#v, #r',
      ExpressionAttributeNames: { '#v': 'mVerifiedAt', '#r': 'mRetained30At' },
    }),
  );
  const item = got.Item;
  if (
    item === undefined ||
    typeof item.mVerifiedAt !== 'string' ||
    item.mRetained30At !== undefined
  )
    return [];
  const verifiedAt = ms(item.mVerifiedAt);
  const last = ms(req.lastSignInAt);
  const cohort = monthOf(item.mVerifiedAt);
  if (verifiedAt === undefined || last === undefined || cohort === undefined) return [];
  const offset = Math.floor((last - verifiedAt) / DAY_MS);
  if (offset < G6_MIN_DAY || offset > G6_MAX_DAY) return [];
  const set = await setMarker(
    req.sub,
    'mRetained30At',
    req.lastSignInAt,
    'attribute_exists(#verified) AND attribute_not_exists(#m)',
  );
  return set === undefined ? [] : [{ name: 'g6Retained', dim: cohort, month: cohort, delta: 1 }];
}

async function importMonth(
  req: Extract<MarkerRequest, { marker: 'importMonth' }>,
): Promise<Increment[]> {
  const item = await setMarker(
    req.sub,
    'mImportMonth',
    req.month,
    'attribute_exists(#verified) AND (attribute_not_exists(#m) OR #m <> :v)',
  );
  return item === undefined ? [] : [{ name: 'g2Users', dim: '_', month: req.month, delta: 1 }];
}

/**
 * Evaluates one marker. Returns the counters to add when this call set it, `[]` when the condition failed.
 * Throws on any other error (the record is then reported in `batchItemFailures`).
 */
export async function applyMarker(req: MarkerRequest): Promise<Increment[]> {
  switch (req.marker) {
    case 'verified':
      return verified(req);
    case 'firstPet':
      return firstPet(req);
    case 'firstTrip':
      return firstTrip(req);
    case 'retained30':
      return retained30(req);
    case 'importMonth':
      return importMonth(req);
  }
}
