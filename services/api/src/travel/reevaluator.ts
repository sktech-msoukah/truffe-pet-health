// `trip-reevaluator` Lambda entry (spec 010 CL-16 to CL-18; plan D4 to D6, CD-1 ON, CD-2 OFF; data-model 010 section 5, T002
// F-14, F-15) [US-054] [FR-164] [FR-169] [NFR-034].
// Two kinds of invocation reach `handler`:
//   - the DynamoDB stream of the main table (event source mapping with the 4 filters of data-model section 5, batch 50,
//     `reportBatchItemFailures`): the code filters below decide again (a filter change must never re-evaluate on a TTL removal);
//   - the asynchronous self-invocation of the publication fan-out (`{ kind: 'fanout', versionId, monthIndex, lastEvaluatedKey }`).
// Stream batch: records are classified (pet data change, or a `RulesCatalog` whose `published` grew), grouped by pet, the
// upcoming `TRIPREF#` links are read once per pet (AP-34), each trip is re-evaluated once (trigger `pet_change`) with the
// change notification inside the store transaction, and the sequence numbers of the records behind a failed pet or trip
// are reported. A publication starts one fan-out chain. Environment: MAIN_TABLE_NAME (+ the rules content in the same table);
// the own function name comes from `TRIP_REEVALUATOR_FUNCTION_NAME` or the runtime's `AWS_LAMBDA_FUNCTION_NAME`.
// Logs: ids and codes only.
import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import { pk } from '@truffe-pet-health/shared/model/keys';
import { canonicalJson } from '@truffe-pet-health/shared/rules/version';
import type { DynamoDBBatchResponse, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { mapLimit } from './facts.ts';
import { parseFanoutEvent, runFanout, startFanoutOnce, type FanoutResult } from './fanout.ts';
import { reevaluateTrip } from './notify.ts';
import { getTrip } from './repository.ts';

export const REEVALUATOR_REGISTERED_MARKER = 'travel.reevaluator-registered';
/** Explicit registration (never a bare side-effect import: `sideEffects: false` bundles drop it); returns the bundle marker. */
export const registerReevaluator = (): string => REEVALUATOR_REGISTERED_MARKER;
registerReevaluator();

/** `Pet` fields that change an evaluation (CL-17); weight, photo and name writes are ignored. */
export const PET_EVALUATED_FIELDS = [
  'species',
  'birthDate',
  'birthDateApproximate',
  'status',
  'frenchCategory',
] as const;
/** `HealthRecord` fact fields (F-15); 006 link counters and 005 text edits are ignored. */
export const RECORD_FACT_FIELDS = [
  'date',
  'time',
  'zone',
  'timeZone',
  'type',
  'valences',
  'isRabies',
  'validFrom',
  'validUntil',
  'rabiesClassification',
  'administeredBy',
] as const;
const PET_ENTITIES = new Set(['PetIdentification', 'Passport']);
const RECORD_CATEGORIES = new Set(['vaccination', 'antiparasitic']);
const ECHINOCOCCUS = 'echinococcus';
const PET_CONCURRENCY = 3;
const TRIP_CONCURRENCY = 3;

type Image = Record<string, unknown>;

const image = (
  data: DynamoDBRecord['dynamodb'],
  which: 'NewImage' | 'OldImage',
): Image | undefined => {
  const raw = data?.[which];
  return raw === undefined ? undefined : unmarshall(raw as Record<string, AttributeValue>);
};

/** Stable comparison: key order and Set order do not matter. */
const norm = (v: unknown): unknown => (v instanceof Set ? [...(v as Set<unknown>)].sort() : v);
const differs = (a: Image | undefined, b: Image | undefined, fields: readonly string[]): boolean =>
  fields.some((f) => canonicalJson(norm(a?.[f]) ?? null) !== canonicalJson(norm(b?.[f]) ?? null));

export type Classified =
  { kind: 'pet'; petId: string } | { kind: 'publication'; versionId: string } | undefined;

const PET_PK = /^PET#([A-Za-z0-9]+)$/;
const petIdOf = (img: Image | undefined): string | undefined =>
  typeof img?.PK === 'string' ? PET_PK.exec(img.PK)?.[1] : undefined;

/** The code filters of data-model section 5 (CL-17, CL-18, F-14, F-15). Returns what to do for one stream record. */
export function classifyRecord(record: DynamoDBRecord): Classified {
  const name = record.eventName;
  if (name === undefined) return undefined;
  // F-14: a TTL or service removal never re-evaluates.
  if (name === 'REMOVE' && record.userIdentity !== undefined) return undefined;
  const next = image(record.dynamodb, 'NewImage');
  const prev = image(record.dynamodb, 'OldImage');
  const current = name === 'REMOVE' ? prev : next;
  const entity = current?.entityType;

  if (entity === 'RulesCatalog') {
    if (name !== 'MODIFY') return undefined;
    const before = Array.isArray(prev?.published) ? prev.published.length : 0;
    const after = Array.isArray(next?.published)
      ? (next.published as { versionId?: unknown }[])
      : [];
    const newest = after.at(-1)?.versionId;
    return after.length > before && typeof newest === 'string'
      ? { kind: 'publication', versionId: newest }
      : undefined;
  }

  const petId = petIdOf(current);
  if (petId === undefined) return undefined;

  if (entity === 'Pet') {
    if (name !== 'MODIFY') return undefined;
    if (next?.status === 'deleting') return undefined;
    return differs(prev, next, PET_EVALUATED_FIELDS) ? { kind: 'pet', petId } : undefined;
  }
  if (typeof entity === 'string' && PET_ENTITIES.has(entity)) return { kind: 'pet', petId };
  if (entity === 'HealthRecord') {
    const category = current?.category;
    if (typeof category !== 'string' || !RECORD_CATEGORIES.has(category)) return undefined;
    if (
      category === 'antiparasitic' &&
      prev?.type !== ECHINOCOCCUS &&
      next?.type !== ECHINOCOCCUS
    ) {
      return undefined;
    }
    if (name === 'MODIFY' && !differs(prev, next, RECORD_FACT_FIELDS)) return undefined;
    return { kind: 'pet', petId };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// AP-34: the upcoming trip links of a pet
// ---------------------------------------------------------------------------

export interface TripRef {
  sub: string;
  tripId: string;
}

let clock: () => Date = () => new Date();
/** Test hook: the clock of the link query; no argument restores the real one. */
export const setReevaluatorClock = (fn?: () => Date): void => {
  clock = fn ?? (() => new Date());
};

/** `TRIPREF#<yesterday UTC>` to `TRIPREF#~` (a trip past in the owner's zone is dropped by `reevaluateTrip`). */
async function queryPetTrips(petId: string): Promise<TripRef[]> {
  const from = new Date(clock().getTime() - 86_400_000).toISOString().slice(0, 10);
  const refs: TripRef[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND #sk BETWEEN :from AND :to',
        ProjectionExpression: '#owner, #trip',
        ExpressionAttributeNames: {
          '#pk': 'PK',
          '#sk': 'SK',
          '#owner': 'ownerId',
          '#trip': 'tripId',
        },
        ExpressionAttributeValues: {
          ':pk': pk.pet(petId),
          ':from': `TRIPREF#${from}`,
          ':to': 'TRIPREF#~',
        },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) {
      if (typeof item.ownerId === 'string' && typeof item.tripId === 'string') {
        refs.push({ sub: item.ownerId, tripId: item.tripId });
      }
    }
    startKey = out.LastEvaluatedKey;
  } while (startKey !== undefined);
  return refs;
}

// ---------------------------------------------------------------------------
// Stream batch
// ---------------------------------------------------------------------------

export async function handleStreamEvent(
  event: DynamoDBStreamEvent,
): Promise<DynamoDBBatchResponse> {
  const failed = new Set<string>();
  const petSeqs = new Map<string, string[]>();
  const publications = new Map<string, string[]>();
  for (const record of event.Records) {
    const seq = record.dynamodb?.SequenceNumber;
    if (seq === undefined) continue;
    let what: Classified;
    try {
      what = classifyRecord(record);
    } catch (err) {
      // A record that cannot be read is skipped: retrying it would never help.
      logger.error('TripStreamRecordUnreadable', {
        event: 'TripStreamRecordUnreadable',
        sequenceNumber: seq,
        error: err instanceof Error ? err.name : 'unknown',
      });
      continue;
    }
    if (what === undefined) continue;
    const bucket = what.kind === 'pet' ? petSeqs : publications;
    const id = what.kind === 'pet' ? what.petId : what.versionId;
    bucket.set(id, [...(bucket.get(id) ?? []), seq]);
  }

  for (const [versionId, seqs] of publications) {
    try {
      const started = await startFanoutOnce(versionId);
      logger.info(started ? 'TripFanoutStarted' : 'TripFanoutAlreadyStarted', {
        event: started ? 'TripFanoutStarted' : 'TripFanoutAlreadyStarted',
        versionId,
      });
    } catch (err) {
      logger.error('TripFanoutStartFailed', {
        event: 'TripFanoutStartFailed',
        versionId,
        error: err instanceof Error ? err.name : 'unknown',
      });
      for (const s of seqs) failed.add(s);
    }
  }

  // One trip once, whatever the number of pets and records behind it (CL-16).
  const trips = new Map<string, { ref: TripRef; seqs: Set<string> }>();
  await mapLimit([...petSeqs], PET_CONCURRENCY, async ([petId, seqs]) => {
    try {
      for (const ref of await queryPetTrips(petId)) {
        const entry = trips.get(`${ref.sub}|${ref.tripId}`) ?? { ref, seqs: new Set<string>() };
        for (const s of seqs) entry.seqs.add(s);
        trips.set(`${ref.sub}|${ref.tripId}`, entry);
      }
    } catch (err) {
      logger.error('TripLinksReadFailed', {
        event: 'TripLinksReadFailed',
        petId,
        error: err instanceof Error ? err.name : 'unknown',
      });
      for (const s of seqs) failed.add(s);
    }
  });

  await mapLimit([...trips.values()], TRIP_CONCURRENCY, async ({ ref, seqs }) => {
    try {
      const trip = await getTrip(ref.sub, ref.tripId, false);
      if (trip === undefined) return;
      await reevaluateTrip(trip, 'pet_change');
    } catch (err) {
      logger.error('TripReevaluationFailed', {
        event: 'TripReevaluationFailed',
        tripId: ref.tripId,
        error: err instanceof Error ? err.name : 'unknown',
      });
      for (const s of seqs) failed.add(s);
    }
  });

  return { batchItemFailures: [...failed].map((itemIdentifier) => ({ itemIdentifier })) };
}

const isStreamEvent = (event: unknown): event is DynamoDBStreamEvent =>
  typeof event === 'object' &&
  event !== null &&
  Array.isArray((event as { Records?: unknown }).Records);

/** Lambda entry: a stream batch (returns the failed sequence numbers) or a fan-out run (returns its counts). */
export async function handler(event: unknown): Promise<DynamoDBBatchResponse | FanoutResult> {
  if (isStreamEvent(event)) return handleStreamEvent(event);
  return runFanout(parseFanoutEvent(event));
}
