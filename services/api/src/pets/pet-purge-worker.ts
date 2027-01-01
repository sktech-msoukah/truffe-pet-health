// Lambda `truffe-pet-health-<env>-pet-purge-worker` [US-022] [FR-055] [FR-099] [NFR-014] [NFR-020] [NFR-029]
// (CL-12, plan D9, data-model.md 003-L and F-04). Called by the `pet-purge` state machine once per unit and per
// continuation:  input { sub, petId, unit, cursor? }   output { done, cursor? }
// Units, in order: notifications, documents, trips, s3, partition, complete. `documents` (006, `documents/pet-purge-unit.ts`)
// and `trips` (010, `travel/purge-unit.ts`) are handled by units registered through `registerPetPurgeUnit`. Every unit is idempotent, stops after ~45 s and returns
// a cursor; the state machine loops while `done` is false (at most 200 iterations per unit).
// F-04: `petsTotal - 1` is written in the SAME transaction as the final META delete of the `partition` unit; a retry
// finds META gone and writes nothing, so the counter is never decremented twice. `complete` only writes the audit.
// Ids, units and counts are logged, nothing else.
import { S3Client } from '@aws-sdk/client-s3';
import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { Id26Schema } from '@truffe-pet-health/shared/api/pets';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import { photoKeys } from '@truffe-pet-health/shared/pets/photo';
import { ATTR, keys, pk, SK_PREFIX } from '@truffe-pet-health/shared/model/keys';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { writeAudit } from '../platform/audit.ts';
import { cancellationReasons, hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { registerDocumentPurgeUnit } from '../documents/pet-purge-unit.ts';
import { registerTripsPurgeUnit } from '../travel/purge-unit.ts';
import { retryBackoff, transact } from './common.ts';
import {
  BATCH,
  deleteKeys,
  deleteS3Prefix,
  expired,
  purgePartition,
  type PurgeCtx,
} from '../platform/partition-purge.ts';

/** A task stops taking new work after this long (Lambda timeout 60 s). */
export const BUDGET_MS = 45_000;
/** Bounded retries of the final transaction on conflicts or throttling. */
const MAX_FINAL_ATTEMPTS = 5;

export const PET_PURGE_UNITS = [
  'notifications',
  'documents',
  'trips',
  's3',
  'partition',
  'complete',
] as const;
export type PetPurgeUnit = (typeof PET_PURGE_UNITS)[number];

export const PetPurgeEventSchema = z.strictObject({
  sub: z.guid(),
  petId: Id26Schema,
  unit: z.enum(PET_PURGE_UNITS),
  cursor: z.string().max(100_000).optional(),
});
export type PetPurgeEvent = z.infer<typeof PetPurgeEventSchema>;
export interface PetPurgeResult {
  done: boolean;
  cursor?: string;
}

export interface PetPurgeDeps {
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
  s3?: Pick<S3Client, 'send'>;
}

/** Unit handler registered by 006 (`documents`) and 010 (`trips`). */
export type PetPurgeUnitHandler = (ctx: PurgeCtx, event: PetPurgeEvent) => Promise<PetPurgeResult>;

const registry = new Map<PetPurgeUnit, PetPurgeUnitHandler>();

/** Registers the handler of `documents` or `trips`; returns the function that removes it (tests). */
export function registerPetPurgeUnit(
  unit: 'documents' | 'trips',
  handler: PetPurgeUnitHandler,
): () => void {
  registry.set(unit, handler);
  return () => {
    if (registry.get(unit) === handler) registry.delete(unit);
  };
}

// 006: the `documents` unit is registered explicitly (bundles are `sideEffects: false`); marker `documents.pet-purge-unit`.
registerDocumentPurgeUnit(registerPetPurgeUnit);
// 010: the `trips` unit, same way; marker `travel.pet-purge-unit`.
registerTripsPurgeUnit(registerPetPurgeUnit);

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

const MORE: PetPurgeResult = { done: false, cursor: Buffer.from('more').toString('base64url') };

/** Cursor of the reminder-notification phase of `notifications`: `notif:` + base64url(LastEvaluatedKey) (or empty). */
const NOTIF_PHASE = 'notif:';

const encodeNotifCursor = (key: Record<string, unknown> | undefined): string =>
  NOTIF_PHASE + (key === undefined ? '' : Buffer.from(JSON.stringify(key)).toString('base64url'));

const decodeNotifCursor = (cursor: string): Record<string, unknown> | undefined => {
  const raw = cursor.slice(NOTIF_PHASE.length);
  if (raw === '') return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

/** Deletes per transaction: 25 `NOTIF` deletes + the counter update (data-model.md 7, F-14). */
const NOTIF_DELETE_BATCH = 25;

/**
 * Phase 2 of `notifications` (T002, F-14): the reminder `Notification` items of the pet (top-level `petId`, no pet id in
 * the key) are deleted with the unread counter adjusted in the same transaction. `k` counts the hits shown as unread
 * (`read = false` and `createdAt > notificationsReadBefore`); readers clamp the counter at 0. A retried page finds
 * nothing left to delete, so the counter is never decremented twice.
 */
async function purgeReminderNotifications(
  ctx: PurgeCtx,
  event: PetPurgeEvent,
  start: Record<string, unknown> | undefined,
): Promise<PetPurgeResult> {
  let startKey = start;
  let readBefore: string | undefined;
  let readBeforeLoaded = false;
  for (;;) {
    if (expired(ctx)) return { done: false, cursor: encodeNotifCursor(startKey) };
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :p)',
        FilterExpression: '#petId = :petId',
        ProjectionExpression: '#pk, #sk, #read, #createdAt',
        ExpressionAttributeNames: {
          '#pk': ATTR.PK,
          '#sk': ATTR.SK,
          '#petId': 'petId',
          '#read': 'read',
          '#createdAt': ATTR.CREATED_AT,
        },
        ExpressionAttributeValues: {
          ':pk': pk.user(event.sub),
          ':p': SK_PREFIX.notification,
          ':petId': event.petId,
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    const hits = page.Items ?? [];
    for (let i = 0; i < hits.length; i += NOTIF_DELETE_BATCH) {
      const chunk = hits.slice(i, i + NOTIF_DELETE_BATCH);
      const unreadCandidates = chunk.filter((item) => item.read === false);
      if (unreadCandidates.length > 0 && !readBeforeLoaded) {
        const counters = await getDocClient().send(
          new GetCommand({
            TableName: mainTableName(),
            Key: keys.userCounters(event.sub),
            ProjectionExpression: '#rb',
            ExpressionAttributeNames: { '#rb': 'notificationsReadBefore' },
            ConsistentRead: true,
          }),
        );
        const value: unknown = counters?.Item?.notificationsReadBefore;
        readBefore = typeof value === 'string' ? value : undefined;
        readBeforeLoaded = true;
      }
      const unread = unreadCandidates.filter(
        (item) =>
          readBefore === undefined ||
          (typeof item[ATTR.CREATED_AT] === 'string' && item[ATTR.CREATED_AT] > readBefore),
      ).length;
      await transact([
        ...chunk.map((item) => ({
          Delete: {
            TableName: mainTableName(),
            Key: { PK: item[ATTR.PK] as string, SK: item[ATTR.SK] as string },
          },
        })),
        ...(unread === 0
          ? []
          : [
              {
                Update: {
                  TableName: mainTableName(),
                  Key: keys.userCounters(event.sub),
                  UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #un :minus',
                  ExpressionAttributeNames: {
                    '#et': ATTR.ENTITY_TYPE,
                    '#un': 'unreadNotifications',
                  },
                  ExpressionAttributeValues: { ':et': 'UserCounters', ':minus': -unread },
                },
              },
            ]),
      ]);
      ctx.deleted += chunk.length;
    }
    startKey = page.LastEvaluatedKey;
    if (startKey === undefined) return { done: true };
  }
}

/**
 * `notifications`: first every `NE#<petId>#...` entry of the owner's user partition (prefix purge, nothing else
 * touched), then the reminder `NOTIF#` items of the pet with the unread counter adjusted (F-14).
 */
async function purgeNotifications(ctx: PurgeCtx, event: PetPurgeEvent): Promise<PetPurgeResult> {
  if (event.cursor?.startsWith(NOTIF_PHASE) !== true) {
    const prefix = `${SK_PREFIX.notificationEntry}${event.petId}#`;
    const done = await purgePartition(ctx, pk.user(event.sub), prefix, { skPrefix: prefix });
    if (!done) return MORE;
  }
  return purgeReminderNotifications(
    ctx,
    event,
    event.cursor?.startsWith(NOTIF_PHASE) === true ? decodeNotifCursor(event.cursor) : undefined,
  );
}

/** `s3`: every version and delete marker under the photo and staging prefixes of the pet. */
async function purgeS3(ctx: PurgeCtx, event: PetPurgeEvent): Promise<PetPurgeResult> {
  const bucket = requireEnv('DOCUMENTS_BUCKET');
  const prefixes = photoKeys.petPrefixes(event.sub, event.petId);
  let index = event.cursor === undefined ? 0 : Number(Buffer.from(event.cursor, 'base64url'));
  if (!Number.isInteger(index) || index < 0) index = 0;
  while (index < prefixes.length) {
    if (!(await deleteS3Prefix(ctx, bucket, prefixes[index]!))) {
      return { done: false, cursor: Buffer.from(String(index)).toString('base64url') };
    }
    index += 1;
  }
  return { done: true };
}

/** Deletes `META` with the counter decrement in one transaction. True when written, false when META was gone. */
async function deleteMetaWithCounter(sub: string, petId: string): Promise<void> {
  for (let n = 1; ; n += 1) {
    try {
      await getDocClient().send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: mainTableName(),
                Key: keys.pet(petId),
                ConditionExpression: 'attribute_exists(PK) AND #status = :deleting',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: { ':deleting': 'deleting' },
              },
            },
            {
              Update: {
                TableName: mainTableName(),
                Key: keys.userCounters(sub),
                UpdateExpression: 'ADD petsTotal :minusOne',
                ExpressionAttributeValues: { ':minusOne': -1 },
              },
            },
          ],
        }),
      );
      return;
    } catch (error) {
      if (hasRetryableCancellation(error)) {
        if (n >= MAX_FINAL_ATTEMPTS) throw error;
        await retryBackoff(n);
        continue;
      }
      const reasons = cancellationReasons(error);
      // META already gone (a retried unit): nothing was written, nothing to decrement.
      if (reasons[0]?.code === 'ConditionalCheckFailed') return;
      throw error;
    }
  }
}

/** `partition`: every item of `PET#<petId>` except `META` first, then `META` + `petsTotal - 1` in one transaction. */
async function purgePetPartition(ctx: PurgeCtx, event: PetPurgeEvent): Promise<PetPurgeResult> {
  const partition = pk.pet(event.petId);
  const META = keys.pet(event.petId).SK;
  for (;;) {
    if (expired(ctx)) return MORE;
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk',
        ExpressionAttributeNames: { '#pk': ATTR.PK, '#sk': ATTR.SK },
        ExpressionAttributeValues: { ':pk': partition },
        ProjectionExpression: '#pk, #sk',
        ConsistentRead: true,
        Limit: BATCH,
      }),
    );
    const found = (page.Items ?? []).map((i) => ({
      PK: i[ATTR.PK] as string,
      SK: i[ATTR.SK] as string,
    }));
    if (found.length === 0) return { done: true };
    const others = found.filter((k) => k.SK !== META);
    if (others.length === 0) {
      await deleteMetaWithCounter(event.sub, event.petId);
      ctx.deleted += 1;
      return { done: true };
    }
    if (!(await deleteKeys(ctx, others))) return MORE;
  }
}

/** `complete`: the audit entry only (F-04: the counter was handled with the META delete). */
async function completePurge(event: PetPurgeEvent): Promise<PetPurgeResult> {
  await writeAudit(
    {
      action: AuditAction.PET_DELETED,
      actorId: event.sub,
      targetType: 'pet',
      targetId: event.petId,
      correlationId: event.petId,
    },
    { bestEffort: true },
  );
  return { done: true };
}

let s3Client: S3Client | undefined;

export async function purgePetUnit(
  event: PetPurgeEvent,
  deps: PetPurgeDeps = {},
): Promise<PetPurgeResult> {
  const nowMs = deps.nowMs ?? Date.now;
  const ctx: PurgeCtx = {
    nowMs,
    deadline: nowMs() + (deps.budgetMs ?? BUDGET_MS),
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    s3: deps.s3 ?? (s3Client ??= new S3Client({})),
    deleted: 0,
  };
  const run = async (): Promise<PetPurgeResult> => {
    switch (event.unit) {
      case 'notifications':
        return purgeNotifications(ctx, event);
      case 'documents':
      case 'trips': {
        const registered = registry.get(event.unit);
        return registered === undefined ? { done: true } : registered(ctx, event);
      }
      case 's3':
        return purgeS3(ctx, event);
      case 'partition':
        return purgePetPartition(ctx, event);
      case 'complete':
        return completePurge(event);
    }
  };
  const result = await run();
  logger.info('PetPurgeUnit', {
    event: 'PetPurgeUnit',
    petId: event.petId,
    unit: event.unit,
    done: result.done,
    deleted: ctx.deleted,
  });
  return result;
}

/** Lambda entry point (invoked by Step Functions). An invalid event fails the task (no retry helps). */
export const handler = async (event: unknown): Promise<PetPurgeResult> =>
  purgePetUnit(PetPurgeEventSchema.parse(event));
