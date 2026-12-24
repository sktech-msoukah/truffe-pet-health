// Weight log of a pet (CL-14) [US-023] [FR-059] [FR-060] [NFR-011] [NFR-023] [NFR-034].
//   GET    /v1/pets/{petId}/weights?from&to   AP-10 (LSI1, all pages, oldest first)
//   POST   /v1/pets/{petId}/weights           transaction 003-J, deterministic id, replay -> 200
//   PUT    /v1/pets/{petId}/weights/{weightId}  UpdateItem 003-K (If-Match, LSI1SK recomputed)
//   DELETE /v1/pets/{petId}/weights/{weightId}  transaction 003-K (If-Match, weightCount - 1)
// Never logs the kg, the note or the date (CL-20): ids and counts only.
import {
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import {
  IdempotencyKeySchema,
  ListWeightsQuerySchema,
  PetIdParamsSchema,
  WeightInputSchema,
  WeightParamsSchema,
  futureDateIssues,
  type WeightEntry,
  type WeightInput,
} from '@truffe-pet-health/shared/api/pets';
import { IfMatchSchema } from '@truffe-pet-health/shared/api/account';
import { ATTR, MAIN_INDEX, keys, lsi1 } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { PETS_LIMITS, PETS_RATE_SCOPES } from '@truffe-pet-health/shared/pets/limits';
import { getAppLimits, withFreshLimit } from '../platform/app-config.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  cancellationReasons,
  hasRetryableCancellation,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
  ValidationError,
} from '../platform/errors.ts';
import { noContent, ok, created } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { readOwnerContext } from '../platform/owner-context.ts';

export const WEIGHT_RATE_LIMIT: RateLimitOptions = {
  scope: PETS_RATE_SCOPES.weightPerAccount,
  key: 'sub',
  ...PETS_LIMITS.weightPerAccount,
};

const MAX_QUERY_PAGES = 10;
const MAX_TX_ATTEMPTS = 3;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt: number): Promise<void> =>
  sleep(Math.round((25 + Math.random() * 25) * attempt));

const etag = (version: number): Record<string, string> => ({ etag: `"v${version}"` });

const issue = (location: string, name: string, code: string): ValidationError =>
  new ValidationError({ details: { issues: [{ path: [location, name], code }] } });

/** `Idempotency-Key` header (required on POST). */
const idempotencyKey = (headers: Record<string, string | undefined>): string => {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  if (raw === undefined || raw === '') throw issue('header', 'Idempotency-Key', 'required');
  const parsed = IdempotencyKeySchema.safeParse(raw.trim());
  if (!parsed.success) throw issue('header', 'Idempotency-Key', 'invalid_format');
  return parsed.data;
};

/** `If-Match` header (required on PUT and DELETE). */
const expectedVersion = (headers: Record<string, string | undefined>): number => {
  const raw = headers['if-match'] ?? headers['If-Match'];
  if (raw === undefined || raw === '') throw issue('header', 'If-Match', 'required');
  const parsed = IfMatchSchema.safeParse(raw.trim());
  if (!parsed.success) throw issue('header', 'If-Match', 'invalid_format');
  return parsed.data;
};

/** Date not after today in the owner's PROFILE time zone, read consistently (CL-14, NFR-023). */
const assertNotFuture = async (sub: string, date: string): Promise<void> => {
  const { timeZone } = await readOwnerContext(sub);
  const issues = futureDateIssues({ date }, todayInZone(timeZone));
  if (issues.length > 0) {
    throw new ValidationError({
      details: { issues: issues.map((i) => ({ path: ['body', i.path], code: i.code })) },
    });
  }
};

const oneDecimal = (kg: number): number => Math.round(kg * 10) / 10;

/** Stored item -> `WeightEntry` of the contract. */
export const toWeightEntry = (item: PlainItem): WeightEntry => {
  const sk = String(item.SK);
  const entry: WeightEntry = {
    weightId: sk.slice('WEIGHT#'.length),
    date: String(item.date),
    kg: Number(item.kg),
    version: Number(item.version),
    createdAt: String(item.createdAt),
    updatedAt: String(item.updatedAt),
  };
  if (typeof item.note === 'string') entry.note = item.note;
  return entry;
};

// ---------------------------------------------------------------------------
// List (AP-10)
// ---------------------------------------------------------------------------

export const listWeightEntries = async (
  petId: string,
  from: string | undefined,
  to: string | undefined,
): Promise<WeightEntry[]> => {
  const items: WeightEntry[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI1,
        KeyConditionExpression: 'PK = :pk AND LSI1SK BETWEEN :lo AND :hi',
        ExpressionAttributeValues: {
          ':pk': keys.pet(petId).PK,
          ':lo': `WEIGHT#${from ?? '0000-01-01'}`,
          ':hi': `WEIGHT#${to ?? '9999-12-31'}#~`,
        },
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) items.push(toWeightEntry(item));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) break;
  }
  return items;
};

export const listWeights = route(
  { schemas: { path: PetIdParamsSchema, query: ListWeightsQuerySchema } },
  async ({ auth, path, query, correlationId }) => {
    const pet = await loadOwnedPet(auth.sub, path.petId);
    const [items, limits] = await Promise.all([
      listWeightEntries(path.petId, query.from, query.to),
      getAppLimits(),
    ]);
    return ok(
      {
        items,
        count: typeof pet.weightCount === 'number' ? pet.weightCount : 0,
        max: limits.maxWeightEntriesPerPet,
        readOnly: pet.status !== 'active',
      },
      { correlationId },
    );
  },
);

// ---------------------------------------------------------------------------
// Add (003-J)
// ---------------------------------------------------------------------------

type Tx = Omit<TransactWriteCommandInput, 'TransactItems'> & {
  TransactItems: NonNullable<TransactWriteCommandInput['TransactItems']>;
};

const isCancelled = (err: unknown): boolean => cancellationReasons(err).length > 0;

/** Runs a transaction; conflicts and throttles retry (3 attempts, jittered), then 503 (never 404/409). */
const transact = async (build: () => Tx): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await getDocClient().send(new TransactWriteCommand(build()));
      return;
    } catch (err) {
      if (!isCancelled(err) || !hasRetryableCancellation(err)) throw err;
      if (attempt >= MAX_TX_ATTEMPTS) throw new ServiceUnavailableError({ cause: err });
      await backoff(attempt);
    }
  }
};

export interface AddWeightResult {
  entry: WeightEntry;
  replay: boolean;
}

export const addWeight = async (
  sub: string,
  petId: string,
  key: string,
  input: WeightInput,
  correlationId?: string,
): Promise<AddWeightResult> => {
  await loadOwnedPet(sub, petId, { requireActive: true });
  await assertNotFuture(sub, input.date);

  const weightId = idFromKey(sub, `weight#${petId}`, key);
  const now = new Date().toISOString();
  const kg = oneDecimal(input.kg);
  const item = {
    ...keys.weightEntry(petId, weightId),
    ...lsi1.weightByDate(input.date, weightId),
    [ATTR.ENTITY_TYPE]: 'WeightEntry',
    ownerId: sub,
    date: input.date,
    kg,
    ...(typeof input.note === 'string' ? { note: input.note } : {}),
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  const build = (max: number): Tx => ({
    TransactItems: [
      {
        Put: {
          TableName: mainTableName(),
          Item: item,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.pet(petId),
          UpdateExpression: 'ADD weightCount :one',
          ConditionExpression:
            '#status = :active AND ownerId = :sub AND (attribute_not_exists(weightCount) OR weightCount < :max)',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':one': 1, ':active': 'active', ':sub': sub, ':max': max },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
    ],
  });

  let max = (await getAppLimits()).maxWeightEntriesPerPet;
  let raisedOnce = false;
  for (;;) {
    try {
      await transact(() => build(max));
      logger.info('weight added', { correlationId, petId, weightId });
      return { entry: toWeightEntry(item), replay: false };
    } catch (err) {
      const [weightReason, metaReason] = cancellationReasons(err);
      if (weightReason === undefined || metaReason === undefined) throw err;
      // A failed WEIGHT# put with an existing item is a replay, read before any META reason (data-model 5, F-10).
      if (weightReason.code === 'ConditionalCheckFailed' && weightReason.item !== undefined) {
        if (weightReason.item.ownerId !== sub) throw new NotFoundError();
        return { entry: toWeightEntry(weightReason.item), replay: true };
      }
      if (metaReason.code !== 'ConditionalCheckFailed') throw err;
      const meta = metaReason.item;
      if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
      if (meta.status !== 'active') {
        throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
      }
      // Only the cap is left: decide on fresh limits (plan D3), retry once when an operator raised it.
      const count = typeof meta.weightCount === 'number' ? meta.weightCount : 0;
      const decision = await withFreshLimit((l) => count < l.maxWeightEntriesPerPet);
      if (!decision.allowed || raisedOnce) {
        throw new LimitReachedError({
          details: { limit: 'weight_entries', max: decision.limits.maxWeightEntriesPerPet },
        });
      }
      raisedOnce = true;
      max = decision.limits.maxWeightEntriesPerPet;
    }
  }
};

export const addWeightRoute = route(
  {
    schemas: { path: PetIdParamsSchema, body: WeightInputSchema },
    rateLimit: [WEIGHT_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const key = idempotencyKey(event.headers ?? {});
    const { entry, replay } = await addWeight(auth.sub, path.petId, key, body, correlationId);
    const headers = { ...etag(entry.version), ...(replay ? { 'idempotent-replay': 'true' } : {}) };
    return replay
      ? ok(entry, { correlationId, headers })
      : created(entry, { correlationId, headers });
  },
);

// ---------------------------------------------------------------------------
// Edit (003-K)
// ---------------------------------------------------------------------------

/** Maps a failed condition on the WEIGHT# item: absent or foreign -> 404, else 409 with the current entry. */
const weightConflict = (sub: string, item: PlainItem | undefined): never => {
  if (item?.ownerId !== sub) throw new NotFoundError();
  throw new ConflictError({ details: { current: toWeightEntry(item) } });
};

export const updateWeight = async (
  sub: string,
  petId: string,
  weightId: string,
  expected: number,
  input: WeightInput,
  correlationId?: string,
): Promise<WeightEntry> => {
  await loadOwnedPet(sub, petId, { requireActive: true });
  await assertNotFuture(sub, input.date);

  const now = new Date().toISOString();
  const note = typeof input.note === 'string' ? input.note : undefined;
  try {
    // Transaction: the META status check sits in the same write as the edit (FR-054, F-09).
    await transact(() => ({
      TransactItems: [
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.weightEntry(petId, weightId),
            UpdateExpression:
              `SET #date = :date, kg = :kg, ${ATTR.LSI1SK} = :lsi, updatedAt = :now, #version = :next` +
              (note === undefined ? ' REMOVE note' : ', note = :note'),
            ConditionExpression: 'attribute_exists(PK) AND ownerId = :sub AND #version = :v',
            ExpressionAttributeNames: { '#date': 'date', '#version': 'version' },
            ExpressionAttributeValues: {
              ':date': input.date,
              ':kg': oneDecimal(input.kg),
              ':lsi': lsi1.weightByDate(input.date, weightId).LSI1SK,
              ':now': now,
              ':next': expected + 1,
              ':sub': sub,
              ':v': expected,
              ...(note === undefined ? {} : { ':note': note }),
            },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        {
          ConditionCheck: {
            TableName: mainTableName(),
            Key: keys.pet(petId),
            ConditionExpression: 'attribute_exists(PK) AND ownerId = :sub AND #status = :active',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
      ],
    }));
  } catch (err) {
    const [weightReason, metaReason] = cancellationReasons(err);
    if (weightReason === undefined || metaReason === undefined) throw err;
    if (weightReason.code === 'ConditionalCheckFailed')
      return weightConflict(sub, weightReason.item);
    if (metaReason.code === 'ConditionalCheckFailed') {
      const meta = metaReason.item;
      if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
      throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
    }
    throw err;
  }
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.weightEntry(petId, weightId),
      ConsistentRead: true,
    }),
  );
  logger.info('weight updated', { correlationId, petId, weightId });
  // Deleted between the write and the read: the entry no longer exists (404), never a malformed 200.
  if (out.Item === undefined) throw new NotFoundError();
  return toWeightEntry(out.Item);
};

export const updateWeightRoute = route(
  {
    schemas: { path: WeightParamsSchema, body: WeightInputSchema },
    rateLimit: [WEIGHT_RATE_LIMIT],
  },
  async ({ auth, path, body, event, correlationId }) => {
    const expected = expectedVersion(event.headers ?? {});
    const entry = await updateWeight(
      auth.sub,
      path.petId,
      path.weightId,
      expected,
      body,
      correlationId,
    );
    return ok(entry, { correlationId, headers: etag(entry.version) });
  },
);

// ---------------------------------------------------------------------------
// Delete (003-K)
// ---------------------------------------------------------------------------

export const deleteWeight = async (
  sub: string,
  petId: string,
  weightId: string,
  expected: number,
  correlationId?: string,
): Promise<void> => {
  await loadOwnedPet(sub, petId, { requireActive: true });
  try {
    await transact(() => ({
      TransactItems: [
        {
          Delete: {
            TableName: mainTableName(),
            Key: keys.weightEntry(petId, weightId),
            ConditionExpression: 'attribute_exists(PK) AND ownerId = :sub AND #version = :v',
            ExpressionAttributeNames: { '#version': 'version' },
            ExpressionAttributeValues: { ':sub': sub, ':v': expected },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        {
          Update: {
            TableName: mainTableName(),
            Key: keys.pet(petId),
            UpdateExpression: 'ADD weightCount :minusOne',
            ConditionExpression: '#status = :active AND ownerId = :sub',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':minusOne': -1, ':active': 'active', ':sub': sub },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
      ],
    }));
    logger.info('weight deleted', { correlationId, petId, weightId });
  } catch (err) {
    const [weightReason, metaReason] = cancellationReasons(err);
    if (weightReason === undefined || metaReason === undefined) throw err;
    if (weightReason.code === 'ConditionalCheckFailed')
      return weightConflict(sub, weightReason.item);
    if (metaReason.code === 'ConditionalCheckFailed') {
      const meta = metaReason.item;
      if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
      throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
    }
    throw err;
  }
};

export const deleteWeightRoute = route(
  { schemas: { path: WeightParamsSchema }, rateLimit: [WEIGHT_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    const expected = expectedVersion(event.headers ?? {});
    await deleteWeight(auth.sub, path.petId, path.weightId, expected, correlationId);
    return noContent({ correlationId });
  },
);

/** Routes for the pets router (T027): handler + method/path of the contract. */
export const WEIGHT_ROUTES = [
  { method: 'GET', path: '/v1/pets/{petId}/weights', handler: listWeights },
  { method: 'POST', path: '/v1/pets/{petId}/weights', handler: addWeightRoute },
  { method: 'PUT', path: '/v1/pets/{petId}/weights/{weightId}', handler: updateWeightRoute },
  { method: 'DELETE', path: '/v1/pets/{petId}/weights/{weightId}', handler: deleteWeightRoute },
] as const;
