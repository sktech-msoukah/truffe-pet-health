// Lambda `truffe-pet-health-<env>-purge-worker` [US-011] [FR-024] [FR-025] [FR-026] [FR-027] [NFR-020] [NFR-014]
// (CL-11, CL-15, plan D5). Called by the `account-purge` state machine once per unit and per continuation:
//   input  { deletionId, sub, unit, cursor? }   output { done, cursor? }
// Units run in the order of `PURGE_UNITS`; `identity` is ALWAYS first (data-model review F-04: the Cognito user is
// deleted before any DynamoDB or S3 data, so no password sign-in can succeed while data is being removed and the
// email address is free within seconds). Every unit is idempotent (a re-run re-reads what is left), stops after
// ~45 s (`BUDGET_MS`) and returns an opaque cursor; the state machine loops while `done` is false. Partitions are
// deleted with `BatchWriteItem` (25 items, `UnprocessedItems` retried with backoff: dev tables run at 8 WCU, F-07)
// and the item that makes a partition discoverable (`META`, `PROFILE`) is deleted last, so a crash leaves it
// discoverable. No personal data is logged: only the deletion id, the unit and counts.
import {
  AdminDeleteUserCommand,
  AdminUserGlobalSignOutCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { S3Client } from '@aws-sdk/client-s3';
import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { AuditAction } from '@truffe-pet-health/shared/identity/audit-actions';
import {
  ATTR,
  GSI1_PREFIX,
  MAIN_INDEX,
  SK_PREFIX,
  keys,
  pk,
  s3Keys,
} from '@truffe-pet-health/shared/model/keys';
import { z } from 'zod';
import { cognitoClient } from '../identity/cognito.ts';
import { writeAudit } from '../platform/audit.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import {
  BATCH,
  deleteKeys,
  deleteS3Prefix,
  errorName,
  expired,
  purgePartition,
  type PurgeCtx,
} from '../platform/partition-purge.ts';
import { deletionPseudoId, evidenceKey } from './evidence.ts';
import { PURGE_UNITS } from './registry.ts';

/** A task stops taking new work after this long (Lambda timeout 60 s). */
export const BUDGET_MS = 45_000;

const SUB_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const PurgeEventSchema = z.strictObject({
  deletionId: z.string().min(1).max(64),
  sub: z.string().regex(SUB_PATTERN),
  unit: z.enum(PURGE_UNITS),
  cursor: z.string().max(100_000).optional(),
});
export type PurgeEvent = z.infer<typeof PurgeEventSchema>;
export interface PurgeResult {
  done: boolean;
  cursor?: string;
}

export interface PurgeDeps {
  /** Clock in ms (tests drive a simulated clock). */
  nowMs?: () => number;
  /** Backoff wait (tests advance the simulated clock). */
  sleep?: (ms: number) => Promise<void>;
  budgetMs?: number;
  s3?: Pick<S3Client, 'send'>;
}

type Ctx = PurgeCtx;

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
};

const encodeCursor = (state: unknown): string =>
  Buffer.from(JSON.stringify(state), 'utf8').toString('base64url');
const decodeCursor = <T>(cursor: string | undefined, fallback: T): T =>
  cursor === undefined
    ? fallback
    : (JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as T);

// ---------------------------------------------------------------------------
// DynamoDB helpers
// ---------------------------------------------------------------------------

interface DiscoveryState {
  pending: string[];
  gsiKey?: Record<string, unknown>;
  exhausted: boolean;
}

/** `pets` / `imports`: partitions found through GSI1 of the owner, each emptied with `META` last. */
async function purgeOwnedPartitions(
  ctx: Ctx,
  sub: string,
  cursor: string | undefined,
  gsiPrefix: string,
  partitionPrefix: string,
): Promise<PurgeResult> {
  const state = decodeCursor<DiscoveryState>(cursor, { pending: [], exhausted: false });
  const result = (): PurgeResult => ({ done: false, cursor: encodeCursor(state) });
  for (;;) {
    const next = state.pending[0];
    if (next !== undefined) {
      if (!(await purgePartition(ctx, next, 'META'))) return result();
      state.pending.shift();
      continue;
    }
    if (state.exhausted) return { done: true };
    if (expired(ctx)) return result();
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI1,
        KeyConditionExpression: '#g1 = :pk AND begins_with(#g2, :p)',
        ExpressionAttributeNames: { '#g1': ATTR.GSI1PK, '#g2': ATTR.GSI1SK, '#pk': ATTR.PK },
        ExpressionAttributeValues: { ':pk': pk.user(sub), ':p': gsiPrefix },
        ProjectionExpression: '#pk',
        Limit: BATCH,
        ...(state.gsiKey !== undefined && { ExclusiveStartKey: state.gsiKey }),
      }),
    );
    const found = (page.Items ?? [])
      .map((i) => i[ATTR.PK] as string)
      .filter((p) => typeof p === 'string' && p.startsWith(partitionPrefix));
    state.pending = [...new Set(found)];
    if (page.LastEvaluatedKey === undefined) {
      state.exhausted = true;
      delete state.gsiKey;
    } else {
      state.gsiKey = page.LastEvaluatedKey;
    }
  }
}

/** `lookups`: pointer items keyed by a hashed identifier (`ICS#<tokenHash>`), found through the owner's items. */
async function purgeLookups(
  ctx: Ctx,
  sub: string,
  cursor: string | undefined,
): Promise<PurgeResult> {
  let startKey = decodeCursor<Record<string, unknown> | undefined>(cursor, undefined);
  do {
    if (expired(ctx)) return { done: false, cursor: encodeCursor(startKey) };
    const page = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :p)',
        ExpressionAttributeNames: { '#pk': ATTR.PK, '#sk': ATTR.SK },
        ExpressionAttributeValues: { ':pk': pk.user(sub), ':p': SK_PREFIX.calendarFeed },
        ProjectionExpression: '#pk, #sk, tokenHash',
        ConsistentRead: true,
        Limit: BATCH,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    const pointers = (page.Items ?? [])
      .map((i): unknown => i.tokenHash)
      .filter((t): t is string => typeof t === 'string' && t.length > 0)
      .map((t) => keys.calendarFeedLookup(t));
    if (pointers.length > 0 && !(await deleteKeys(ctx, pointers))) {
      return { done: false, cursor: encodeCursor(startKey) };
    }
    startKey = page.LastEvaluatedKey;
  } while (startKey !== undefined);
  return { done: true };
}

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

/** `identity`: global sign-out, then `AdminDeleteUser`; a missing user is "done" (idempotent). */
async function purgeIdentity(sub: string): Promise<PurgeResult> {
  const UserPoolId = requireEnv('USER_POOL_ID');
  try {
    await cognitoClient.send(new AdminUserGlobalSignOutCommand({ UserPoolId, Username: sub }));
    await cognitoClient.send(new AdminDeleteUserCommand({ UserPoolId, Username: sub }));
  } catch (error) {
    if (errorName(error) !== 'UserNotFoundException') throw error;
  }
  return { done: true };
}

/**
 * The S3 prefixes of a user (registry: `vault/`, `uploads/`, `photos/` in documents; `exports/`, `summaries/`), plus
 * the 007 import outputs `imports/<sub>/` (CL-33). The import staging uploads `uploads/<sub>/imports/` sit under
 * `uploads/<sub>/` and are also listed so the intent is explicit and survives a narrowing of the broad prefix.
 */
const s3Targets = (sub: string): { bucket: string; prefix: string }[] => {
  const documents = requireEnv('DOCUMENTS_BUCKET');
  const exportsBucket = requireEnv('EXPORTS_BUCKET');
  return [
    { bucket: documents, prefix: `vault/${sub}/` },
    { bucket: documents, prefix: `uploads/${sub}/` },
    { bucket: documents, prefix: `photos/${sub}/` },
    { bucket: documents, prefix: s3Keys.accountImportsPrefix(sub) },
    { bucket: documents, prefix: s3Keys.accountImportStagingPrefix(sub) },
    { bucket: exportsBucket, prefix: `exports/${sub}/` },
    { bucket: exportsBucket, prefix: `summaries/${sub}/` },
  ];
};

/** `s3`: every object version and delete marker under the prefixes, deleted with their `VersionId`. */
async function purgeS3(ctx: Ctx, sub: string, cursor: string | undefined): Promise<PurgeResult> {
  const targets = s3Targets(sub);
  let index = decodeCursor<number>(cursor, 0);
  while (index < targets.length) {
    const { bucket, prefix } = targets[index]!;
    if (!(await deleteS3Prefix(ctx, bucket, prefix))) {
      return { done: false, cursor: encodeCursor(index) };
    }
    index += 1;
  }
  return { done: true };
}

/** `complete`: the evidence item keeps only `requestedAt`, `completedAt`, `trigger`, `expiresAt` (FR-027). */
async function completeDeletion(sub: string, deletionId: string): Promise<PurgeResult> {
  const hmac = await deletionPseudoId(sub);
  const key = evidenceKey(hmac);
  const now = new Date();
  let updated = true;
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: key,
        UpdateExpression: 'SET completedAt = :now REMOVE pendingSub, deletionId, #g1, #g2',
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(completedAt)',
        ExpressionAttributeNames: { '#g1': ATTR.GSI2PK, '#g2': ATTR.GSI2SK },
        ExpressionAttributeValues: { ':now': now.toISOString() },
      }),
    );
  } catch (error) {
    if (errorName(error) !== 'ConditionalCheckFailedException') throw error;
    updated = false; // already completed by an earlier run: no second audit entry
  }
  if (updated) {
    await writeAudit(
      {
        action: AuditAction.DELETION_COMPLETED,
        actorId: 'anon',
        targetType: 'user',
        targetId: sub,
        correlationId: deletionId,
      },
      { bestEffort: true },
    );
  }
  return { done: true };
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

export async function purgeUnit(event: PurgeEvent, deps: PurgeDeps = {}): Promise<PurgeResult> {
  const nowMs = deps.nowMs ?? Date.now;
  const ctx: Ctx = {
    nowMs,
    deadline: nowMs() + (deps.budgetMs ?? BUDGET_MS),
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    s3: deps.s3 ?? (s3Client ??= new S3Client({})),
    deleted: 0,
  };
  const { sub, unit, cursor, deletionId } = event;
  const run = async (): Promise<PurgeResult> => {
    switch (unit) {
      case 'identity':
        return purgeIdentity(sub);
      case 'pets':
        return purgeOwnedPartitions(ctx, sub, cursor, GSI1_PREFIX.pet, 'PET#');
      case 'imports':
        return purgeOwnedPartitions(ctx, sub, cursor, GSI1_PREFIX.import, 'IMPORT#');
      case 'grants':
        // FR-026 (CL-15): no ShareGrant is written before 014, which implements this unit.
        return { done: true };
      case 'lookups':
        return purgeLookups(ctx, sub, cursor);
      case 's3':
        return purgeS3(ctx, sub, cursor);
      case 'user-partition':
        return purgeUserPartition(ctx, sub);
      case 'complete':
        return completeDeletion(sub, deletionId);
    }
  };
  const result = await run();
  logger.info('PurgeUnit', {
    event: 'PurgeUnit',
    deletionId,
    unit,
    done: result.done,
    deleted: ctx.deleted,
  });
  return result;
}

let s3Client: S3Client | undefined;

/** `user-partition`: everything under `USER#<sub>`, `PROFILE` last. */
async function purgeUserPartition(ctx: Ctx, sub: string): Promise<PurgeResult> {
  const done = await purgePartition(ctx, pk.user(sub), keys.userProfile(sub).SK);
  return done ? { done: true } : { done: false, cursor: encodeCursor('more') };
}

/** Lambda entry point (invoked by Step Functions). An invalid event fails the task (no retry helps). */
export const handler = async (event: unknown): Promise<PurgeResult> =>
  purgeUnit(PurgeEventSchema.parse(event));
