// `metrics-aggregator` Lambda entry (011 CL-11, CL-13, D5, D6; data-model 011 section 3 to 5) [US-070] [FR-206] [NFR-021].
// DynamoDB stream of the main table (4 filter patterns of data-model section 4, batch 100, window 60 s,
// `reportBatchItemFailures`). The code allow-lists decide again (`rules.ts`). Per batch: records become increments and
// conditional markers (`markers.ts`, in stream order, before their counters); increments reduce to one `UpdateItem ADD` per
// key (at most 10 in parallel); `METRICS#META/COLLECTION` is written once. A failing record reports its sequence number.
// Environment: MAIN_TABLE_NAME. Logs: counts and metric names only, never an id.
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import type { DynamoDBBatchResponse, DynamoDBStreamEvent } from 'aws-lambda';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { mapLimit } from '../travel/facts.ts';
import { applyMarker } from './markers.ts';
import { effectOf, eventInstant, incrementKey, type Increment } from './rules.ts';

export const AGGREGATOR_REGISTERED_MARKER = 'metrics.aggregator-registered';
/** Explicit registration (never a bare side-effect import: `sideEffects: false` bundles drop it); returns the bundle marker. */
export const registerMetricsAggregator = (): string => AGGREGATOR_REGISTERED_MARKER;
registerMetricsAggregator();

const WRITE_CONCURRENCY = 10;

let clock: () => Date = () => new Date();
/** Test hook: the clock; no argument restores the real one. */
export const setAggregatorClock = (fn?: () => Date): void => {
  clock = fn ?? (() => new Date());
};

let collectedFromCache: string | undefined;
/** Test hook: forgets the cached `collectedFrom`. */
export const resetAggregatorCache = (): void => {
  collectedFromCache = undefined;
};

const isConditionFailed = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as { name?: unknown }).name === 'ConditionalCheckFailedException';

/** AP-90: read once per container life once set (EC). */
async function readCollectedFrom(): Promise<string | undefined> {
  if (collectedFromCache !== undefined) return collectedFromCache;
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.metricsCollection(),
      ProjectionExpression: '#c',
      ExpressionAttributeNames: { '#c': 'collectedFrom' },
    }),
  );
  const value: unknown = out.Item?.collectedFrom;
  if (typeof value === 'string') collectedFromCache = value;
  return collectedFromCache;
}

/** First successful batch writes `collectedFrom` once (`attribute_not_exists`); a conditional failure is ignored. */
async function writeCollectedFrom(nowIso: string): Promise<void> {
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: {
          ...keys.metricsCollection(),
          entityType: 'MetricAggregate',
          collectedFrom: nowIso,
          updatedAt: nowIso,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    collectedFromCache = nowIso;
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    collectedFromCache = undefined;
    await readCollectedFrom();
  }
}

/** AP-91: `ADD value` + `SET updatedAt`; nothing else is ever written to an aggregate. */
async function writeIncrement(
  key: { PK: string; SK: string },
  delta: number,
  nowIso: string,
): Promise<void> {
  await getDocClient().send(
    new UpdateCommand({
      TableName: mainTableName(),
      Key: key,
      UpdateExpression: 'ADD #v :d SET #u = :now, #et = if_not_exists(#et, :et)',
      ExpressionAttributeNames: { '#v': 'value', '#u': 'updatedAt', '#et': 'entityType' },
      ExpressionAttributeValues: { ':d': delta, ':now': nowIso, ':et': 'MetricAggregate' },
    }),
  );
}

interface Pending {
  delta: number;
  seqs: Set<string>;
}

export async function handleStreamEvent(
  event: DynamoDBStreamEvent,
): Promise<DynamoDBBatchResponse> {
  const now = clock();
  const nowIso = now.toISOString();
  const failed = new Set<string>();
  const totals = new Map<string, Pending & { key: { PK: string; SK: string } }>();
  let collectedFrom: string | undefined;
  let collectedFromReadFailed = false;
  try {
    collectedFrom = await readCollectedFrom();
  } catch (err) {
    collectedFromReadFailed = true;
    logger.error('MetricCollectionReadFailed', {
      event: 'MetricCollectionReadFailed',
      error: err instanceof Error ? err.name : 'unknown',
    });
  }

  const collect = (inc: Increment, seq: string): void => {
    const key = incrementKey(inc);
    if (key === undefined || inc.delta === 0) return;
    const id = `${key.PK}|${key.SK}`;
    const entry = totals.get(id) ?? { key, delta: 0, seqs: new Set<string>() };
    entry.delta += inc.delta;
    entry.seqs.add(seq);
    totals.set(id, entry);
  };

  let records = 0;
  for (const record of event.Records) {
    const seq = record.dynamodb?.SequenceNumber;
    if (seq === undefined) continue;
    records += 1;
    if (collectedFromReadFailed) {
      failed.add(seq);
      continue;
    }
    let effect;
    try {
      effect = effectOf(record, eventInstant(record, now), {
        collectedFrom: collectedFrom ?? nowIso,
      });
    } catch (err) {
      // A record that cannot be read is skipped: retrying it would never help.
      logger.error('MetricStreamRecordUnreadable', {
        event: 'MetricStreamRecordUnreadable',
        sequenceNumber: seq,
        error: err instanceof Error ? err.name : 'unknown',
      });
      continue;
    }
    for (const metric of effect.unknown) {
      logger.warn('MetricUnknown', { event: 'MetricUnknown', metric });
    }
    const increments = [...effect.increments];
    try {
      for (const marker of effect.markers) increments.push(...(await applyMarker(marker)));
    } catch (err) {
      logger.error('MetricMarkerFailed', {
        event: 'MetricMarkerFailed',
        error: err instanceof Error ? err.name : 'unknown',
      });
      failed.add(seq);
      continue;
    }
    for (const inc of increments) {
      if (incrementKey(inc) === undefined) {
        logger.warn('MetricUnknown', { event: 'MetricUnknown', metric: `${inc.name}#${inc.dim}` });
        continue;
      }
      collect(inc, seq);
    }
  }

  let writes = 0;
  await mapLimit([...totals.values()], WRITE_CONCURRENCY, async (entry) => {
    try {
      await writeIncrement(entry.key, entry.delta, nowIso);
      writes += 1;
    } catch (err) {
      logger.error('MetricWriteFailed', {
        event: 'MetricWriteFailed',
        error: err instanceof Error ? err.name : 'unknown',
      });
      for (const s of entry.seqs) failed.add(s);
    }
  });

  if (!collectedFromReadFailed && collectedFrom === undefined && failed.size === 0 && records > 0) {
    try {
      await writeCollectedFrom(nowIso);
    } catch (err) {
      logger.error('MetricCollectionWriteFailed', {
        event: 'MetricCollectionWriteFailed',
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  }

  logger.info('MetricsBatchAggregated', { event: 'MetricsBatchAggregated', records, writes });
  return { batchItemFailures: [...failed].map((itemIdentifier) => ({ itemIdentifier })) };
}

/** Lambda entry. */
export const handler = (event: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> =>
  handleStreamEvent(event);
