// Publication fan-out of `trip-reevaluator` (spec 010 CL-18; plan D6, CD-2 OFF; data-model 010 AP-35, T002 F-01) [FR-204]
// [FR-164] [NFR-034]. One asynchronous self-invoked chain per publication, never SQS:
//   1. wait until the catalogue shows `versionId` (<= 3 consistent reads, 5 s apart; the read also refreshes the 10 s cache);
//   2. query the GSI2 buckets `TRIPMONTH#<yyyy-mm>`, month index 0 to `TRIP_FANOUT_MONTHS` (37 buckets, the month of `lastDay`),
//      pages of <= 100 keys (KEYS_ONLY), `BatchGetItem` the trips (EC), skip past ones, re-evaluate each (`rules_published`);
//   3. after 100 trips or 240 s, invoke itself (`InvocationType: 'Event'`) with `{ versionId, monthIndex, lastEvaluatedKey }`.
// The cursor is always a valid `ExclusiveStartKey` (the key of the last processed item, or the page's own). Idempotent: a
// duplicate chain finds the stored hash and writes nothing. A failing trip is logged and left to the next view or event.
// Logs `TripFanoutProgress { versionId, evaluated, changed, notified, ... }` per run (ids and counts only).
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { BatchGetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import { TRAVEL_LIMITS, TRIP_FANOUT_MONTHS } from '@truffe-pet-health/shared/travel/limits';
import { z } from 'zod';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { readCatalog, type Catalog } from '../rules/catalog.ts';
import { mapLimit } from './facts.ts';
import { reevaluateTrip, type ReevaluateOutcome } from './notify.ts';
import type { TripItem } from './repository.ts';
import { fieldsOf, lastDayOf } from './write.ts';

export const FANOUT_KIND = 'fanout';
/** Time budget of one run, in milliseconds (the function timeout is longer). */
export const FANOUT_BUDGET_MS = 240_000;
const CATALOG_READS = 3;
const CATALOG_WAIT_MS = 5000;
const TRIP_CONCURRENCY = 4;
const SUB_BATCH = 10;
const UNPROCESSED_ATTEMPTS = 4;

export const FanoutEventSchema = z.strictObject({
  kind: z.literal(FANOUT_KIND),
  versionId: z.string().min(1).max(64),
  monthIndex: z.number().int().min(0).max(TRIP_FANOUT_MONTHS),
  lastEvaluatedKey: z.record(z.string(), z.string()).nullable(),
});
export type FanoutEvent = z.infer<typeof FanoutEventSchema>;

export const parseFanoutEvent = (event: unknown): FanoutEvent => FanoutEventSchema.parse(event);

export interface FanoutResult {
  evaluated: number;
  changed: number;
  notified: number;
  skipped: number;
  failed: number;
  /** A continuation was invoked. */
  continued: boolean;
}

export class CatalogLagError extends Error {
  constructor(readonly versionId: string) {
    super(`catalogue does not show ${versionId}`);
    this.name = 'CatalogLagError';
  }
}

export interface FanoutDeps {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  lambda: { send: (command: InvokeCommand) => Promise<unknown> };
  readCatalog: (options?: { consistent?: boolean }) => Promise<Catalog>;
  reevaluate: (trip: TripItem) => Promise<ReevaluateOutcome>;
  chunk: number;
  budgetMs: number;
}

let defaultLambda: LambdaClient | undefined;
const defaultDeps = (): FanoutDeps => ({
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  lambda: {
    send: (command) => (defaultLambda ??= new LambdaClient({})).send(command),
  },
  readCatalog,
  reevaluate: (trip) => reevaluateTrip(trip, 'rules_published'),
  chunk: TRAVEL_LIMITS.fanOutChunk,
  budgetMs: FANOUT_BUDGET_MS,
});

let deps: FanoutDeps = defaultDeps();

/** Test hook: replaces the Lambda client, the clock, the sleep and the readers; no argument restores the real ones. */
export const setFanoutDeps = (over?: Partial<FanoutDeps>): void => {
  deps = { ...defaultDeps(), ...over };
};

// ---------------------------------------------------------------------------
// Self-invocation
// ---------------------------------------------------------------------------

const ownFunctionName = (): string => {
  const name = process.env.TRIP_REEVALUATOR_FUNCTION_NAME ?? process.env.AWS_LAMBDA_FUNCTION_NAME;
  if (!name) throw new Error('Missing the function name of trip-reevaluator');
  return name;
};

/** Asynchronous invoke of this function with a fan-out payload. */
export async function invokeFanout(event: FanoutEvent): Promise<void> {
  await deps.lambda.send(
    new InvokeCommand({
      FunctionName: ownFunctionName(),
      InvocationType: 'Event',
      Payload: Buffer.from(JSON.stringify(event)),
    }),
  );
}

/** Starts the chain of a publication (called by the stream handler). */
export const startFanout = (versionId: string): Promise<void> =>
  invokeFanout({ kind: FANOUT_KIND, versionId, monthIndex: 0, lastEvaluatedKey: null });

// ---------------------------------------------------------------------------
// Catalogue lag
// ---------------------------------------------------------------------------

async function waitForVersion(versionId: string): Promise<void> {
  for (let read = 1; read <= CATALOG_READS; read += 1) {
    const catalog = await deps.readCatalog({ consistent: true });
    if (catalog.published.some((e) => e.versionId === versionId)) return;
    if (read < CATALOG_READS) await deps.sleep(CATALOG_WAIT_MS);
  }
  logger.warn('TripFanoutCatalogLag', { event: 'TripFanoutCatalogLag', versionId });
  throw new CatalogLagError(versionId);
}

// ---------------------------------------------------------------------------
// Reads (AP-35)
// ---------------------------------------------------------------------------

type Key = Record<string, string>;

/** `yyyy-mm` of the month `index` months after the month of `today` (`yyyy-mm-dd`). */
export function bucketMonth(today: string, index: number): string {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1 + index;
  const y = year + Math.floor(month / 12);
  const m = (month % 12) + 1;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
}

interface Page {
  keys: (Key & { PK: string; SK: string })[];
  lastEvaluatedKey: Key | undefined;
}

async function queryBucket(month: string, startKey: Key | undefined, limit: number): Promise<Page> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.GSI2,
      KeyConditionExpression: '#pk = :pk',
      ExpressionAttributeNames: { '#pk': 'GSI2PK' },
      ExpressionAttributeValues: { ':pk': `TRIPMONTH#${month}` },
      Limit: limit,
      ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
    }),
  );
  return {
    keys: (out.Items ?? []) as Page['keys'],
    lastEvaluatedKey: out.LastEvaluatedKey as Key | undefined,
  };
}

/** `BatchGetItem` (EC) of the base trips; `UnprocessedKeys` are retried a few times. */
async function readTrips(keys: Page['keys']): Promise<Map<string, TripItem>> {
  const table = mainTableName();
  const found = new Map<string, TripItem>();
  let pending: { PK: string; SK: string }[] = keys.map((k) => ({ PK: k.PK, SK: k.SK }));
  for (let attempt = 1; pending.length > 0; attempt += 1) {
    if (attempt > UNPROCESSED_ATTEMPTS) throw new Error('BatchGetItem left unprocessed keys');
    const out = await getDocClient().send(
      new BatchGetCommand({ RequestItems: { [table]: { Keys: pending } } }),
    );
    for (const item of out.Responses?.[table] ?? []) found.set(`${item.PK}|${item.SK}`, item);
    pending = (out.UnprocessedKeys?.[table]?.Keys ?? []) as { PK: string; SK: string }[];
  }
  return found;
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

const dayBefore = (now: Date): string =>
  new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);

export async function runFanout(event: FanoutEvent): Promise<FanoutResult> {
  await waitForVersion(event.versionId);
  const started = deps.now();
  const today = started.toISOString().slice(0, 10);
  // A trip whose last day is before this date is past in every zone; the exact owner-zone test is in `reevaluateTrip`.
  const horizon = dayBefore(started);
  const result: FanoutResult = {
    evaluated: 0,
    changed: 0,
    notified: 0,
    skipped: 0,
    failed: 0,
    continued: false,
  };

  let monthIndex = event.monthIndex;
  let startKey: Key | undefined = event.lastEvaluatedKey ?? undefined;
  let read = 0;
  let stop = false;

  while (!stop && monthIndex <= TRIP_FANOUT_MONTHS) {
    const page = await queryBucket(bucketMonth(today, monthIndex), startKey, deps.chunk - read);
    const trips = await readTrips(page.keys);
    let consumed = 0;
    for (let i = 0; i < page.keys.length; i += SUB_BATCH) {
      const batch = page.keys.slice(i, i + SUB_BATCH);
      const outcomes = await mapLimit(batch, TRIP_CONCURRENCY, async (key) => {
        const trip = trips.get(`${key.PK}|${key.SK}`);
        if (trip === undefined || lastDayOf(fieldsOf(trip)) < horizon) return 'skipped' as const;
        try {
          return await deps.reevaluate(trip);
        } catch (err) {
          logger.error('TripReevaluationFailed', {
            event: 'TripReevaluationFailed',
            tripId: String(trip.tripId),
            versionId: event.versionId,
            error: err instanceof Error ? err.name : 'unknown',
          });
          return 'failed' as const;
        }
      });
      for (const o of outcomes) {
        if (o === 'failed') result.failed += 1;
        else if (o === 'skipped') result.skipped += 1;
        else if (o.status === 'stored') {
          result.evaluated += 1;
          result.changed += 1;
          if (o.notified) result.notified += 1;
        } else if (o.status === 'unchanged') result.evaluated += 1;
        else result.skipped += 1;
      }
      consumed += batch.length;
      const last = batch.at(-1)!;
      const elapsed = deps.now().getTime() - started.getTime();
      if (consumed < page.keys.length && elapsed >= deps.budgetMs) {
        startKey = pickKey(last);
        stop = true;
        break;
      }
    }
    read += consumed;
    if (stop) break;
    if (page.lastEvaluatedKey === undefined) {
      monthIndex += 1;
      startKey = undefined;
    } else {
      startKey = page.lastEvaluatedKey;
    }
    const elapsed = deps.now().getTime() - started.getTime();
    if (read >= deps.chunk || elapsed >= deps.budgetMs) stop = true;
  }

  const more = monthIndex <= TRIP_FANOUT_MONTHS;
  if (more) {
    await invokeFanout({
      kind: FANOUT_KIND,
      versionId: event.versionId,
      monthIndex,
      lastEvaluatedKey: startKey ?? null,
    });
    result.continued = true;
  }
  logger.info('TripFanoutProgress', {
    event: 'TripFanoutProgress',
    versionId: event.versionId,
    evaluated: result.evaluated,
    changed: result.changed,
    notified: result.notified,
    failed: result.failed,
    cursor: more ? monthIndex : null,
    done: !more,
  });
  return result;
}

/** The index key attributes of a KEYS_ONLY item: a valid `ExclusiveStartKey` of the GSI2 query. */
const pickKey = (item: Key): Key => ({
  PK: item.PK!,
  SK: item.SK!,
  GSI2PK: item.GSI2PK!,
  GSI2SK: item.GSI2SK!,
});
