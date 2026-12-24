// Shared purge helpers extracted from `account/purge-worker.ts` (no behaviour change) [FR-055] [FR-024].
// Budgeted, idempotent deletion of a DynamoDB partition (BatchWriteItem with `UnprocessedItems` backoff, the item that
// makes the partition discoverable deleted last) and of every S3 object version / delete marker under a prefix.
import { DeleteObjectsCommand, ListObjectVersionsCommand, type S3Client } from '@aws-sdk/client-s3';
import { BatchWriteCommand, DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ATTR, type PrimaryKey } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from './ddb.ts';

export const BATCH = 25;
const MAX_BACKOFF_MS = 2_000;
/** Errors that mean "retry later" for a batch write (handled like `UnprocessedItems`). */
const THROTTLE_NAMES = new Set([
  'ProvisionedThroughputExceededException',
  'ThrottlingException',
  'RequestLimitExceeded',
]);

/** Budget / deadline context shared by the helpers; `deleted` counts the items removed. */
export interface PurgeCtx {
  deadline: number;
  nowMs: () => number;
  sleep: (ms: number) => Promise<void>;
  s3: Pick<S3Client, 'send'>;
  deleted: number;
}

export const expired = (ctx: PurgeCtx): boolean => ctx.nowMs() >= ctx.deadline;

export const errorName = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string'
    ? error.name
    : undefined;

/**
 * Deletes the keys with `BatchWriteItem`, retrying `UnprocessedItems` (and throttling errors) with exponential backoff.
 * Returns false when the budget ran out first: the keys left stay in the table and the next run finds them again.
 */
export async function deleteKeys(ctx: PurgeCtx, items: PrimaryKey[]): Promise<boolean> {
  const TableName = mainTableName();
  let pending: Record<string, unknown>[] = items.map((Key) => ({ DeleteRequest: { Key } }));
  let attempt = 0;
  while (pending.length > 0) {
    const before = pending.length;
    try {
      const out = await getDocClient().send(
        new BatchWriteCommand({ RequestItems: { [TableName]: pending } }),
      );
      pending = out.UnprocessedItems?.[TableName] ?? [];
    } catch (error) {
      const name = errorName(error);
      if (name === undefined || !THROTTLE_NAMES.has(name)) throw error;
    }
    ctx.deleted += before - pending.length;
    if (pending.length === 0) return true;
    if (pending.length < before) attempt = 0;
    if (expired(ctx)) return false;
    await ctx.sleep(Math.min(50 * 2 ** attempt, MAX_BACKOFF_MS));
    attempt += 1;
  }
  return true;
}

/**
 * Empties the partition `partition` (items other than `lastSk` first, then `lastSk`). Returns false when the budget
 * ran out. Strongly consistent reads: a page that holds only `lastSk` means nothing else is left.
 * `skPrefix` restricts the purge to the sort keys starting with it (`lastSk` is then deleted only if it matches).
 */
export async function purgePartition(
  ctx: PurgeCtx,
  partition: string,
  lastSk: string,
  options: { skPrefix?: string } = {},
): Promise<boolean> {
  const TableName = mainTableName();
  const { skPrefix } = options;
  for (;;) {
    if (expired(ctx)) return false;
    const page = await getDocClient().send(
      new QueryCommand({
        TableName,
        KeyConditionExpression:
          skPrefix === undefined ? '#pk = :pk' : '#pk = :pk AND begins_with(#sk, :p)',
        ExpressionAttributeNames: { '#pk': ATTR.PK, '#sk': ATTR.SK },
        ExpressionAttributeValues: {
          ':pk': partition,
          ...(skPrefix !== undefined && { ':p': skPrefix }),
        },
        ProjectionExpression: '#pk, #sk',
        ConsistentRead: true,
        Limit: BATCH,
      }),
    );
    const found = (page.Items ?? []).map((i) => ({
      PK: i[ATTR.PK] as string,
      SK: i[ATTR.SK] as string,
    }));
    const others = found.filter((k) => k.SK !== lastSk);
    if (others.length === 0) {
      if (found.length > 0) {
        await getDocClient().send(
          new DeleteCommand({ TableName, Key: { PK: partition, SK: lastSk } }),
        );
        ctx.deleted += 1;
      }
      return true;
    }
    if (!(await deleteKeys(ctx, others))) return false;
  }
}

/**
 * Deletes every object version and delete marker under `prefix` (with their `VersionId`). Returns false when the
 * budget ran out first (the next run lists what is left).
 */
export async function deleteS3Prefix(
  ctx: PurgeCtx,
  bucket: string,
  prefix: string,
): Promise<boolean> {
  for (;;) {
    if (expired(ctx)) return false;
    const listed = await ctx.s3.send(
      new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix, MaxKeys: 1000 }),
    );
    const objects = [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])]
      .filter((o) => o.Key !== undefined)
      .map((o) => ({ Key: o.Key!, VersionId: o.VersionId }));
    if (objects.length === 0) return true;
    const out = await ctx.s3.send(
      new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }),
    );
    if ((out.Errors?.length ?? 0) > 0) {
      throw new Error(`S3 DeleteObjects failed for ${String(out.Errors?.length)} objects`);
    }
    ctx.deleted += objects.length;
  }
}
