// Spend counter and guard (D18, CL-31, data-model 2.7 R-4) [NFR-027] [NFR-031].
// `AISPEND#<yyyy-mm>/TOTAL`: one `ADD` per worker run with the run totals, flat per-model attributes
// `usd:<modelId>` / `pages:<modelId>` (no nested map: `ADD` on a missing map path fails). The write is skipped when
// no page was billed. The guard read is eventually consistent and cached 60 s.
import { GetCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { logger } from '../../platform/logger.ts';

export const GUARD_CACHE_MS = 60_000;
const DAY_S = 86_400;

export interface SpendDeps {
  client?: DynamoDBDocumentClient;
  tableName?: string;
  now?: () => number;
}

/** `yyyy-mm` (UTC) of an instant. */
export const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7);

/** Epoch seconds of the end of `month` plus 400 days (TTL). */
export function spendExpiresAt(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return Math.floor(Date.UTC(y, m, 1) / 1000) + 400 * DAY_S;
}

const guardCache = new Map<string, { spent: number; at: number }>();

/** Spent micro-USD of the month (eventually consistent read, cached 60 s). 0 when the item does not exist. */
export async function readSpentMicroUsd(month: string, deps: SpendDeps = {}): Promise<number> {
  const now = (deps.now ?? Date.now)();
  const hit = guardCache.get(month);
  if (hit !== undefined && now - hit.at < GUARD_CACHE_MS) return hit.spent;
  const out = await (deps.client ?? getDocClient()).send(
    new GetCommand({
      TableName: deps.tableName ?? mainTableName(),
      Key: keys.aiSpend(month),
      ConsistentRead: false,
    }),
  );
  const raw = (out.Item as { spentMicroUsd?: unknown } | undefined)?.spentMicroUsd;
  const spent = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
  guardCache.set(month, { spent, at: now });
  return spent;
}

/** True when the month spend reached the guard: the page must fail `ai_unavailable` without a call. */
export async function isSpendGuardReached(
  month: string,
  guardMicroUsd: number,
  deps: SpendDeps = {},
): Promise<boolean> {
  return (await readSpentMicroUsd(month, deps)) >= guardMicroUsd;
}

export interface SpendRun {
  month: string;
  /** Pinned `META.modelId`. */
  modelId: string;
  costMicroUsd: number;
  /** Pages billed in this run (real model calls). */
  pagesBilled: number;
}

/** The attributes `recordSpend` reads back from `ReturnValues: ALL_NEW` (data-model 2.3). */
export interface SpendItem {
  spentMicroUsd?: number;
  alert80At?: string;
  alert100At?: string;
}

/**
 * Adds the totals of one worker run and returns the new total (`undefined`: no page billed, no write). The
 * `ReturnValues: ALL_NEW` item (total and existing markers) is handed to `onItem` so `markThresholds` never re-attempts
 * a marker that is already set.
 */
export async function recordSpend(
  run: SpendRun,
  deps: SpendDeps = {},
  onItem?: (item: SpendItem) => void,
): Promise<number | undefined> {
  if (run.pagesBilled <= 0) return undefined;
  const now = (deps.now ?? Date.now)();
  const out = await (deps.client ?? getDocClient()).send(
    new UpdateCommand({
      TableName: deps.tableName ?? mainTableName(),
      Key: keys.aiSpend(run.month),
      UpdateExpression:
        'ADD #spent :c, #pages :n, #mUsd :c, #mPages :n SET #updatedAt = :now, #expiresAt = if_not_exists(#expiresAt, :exp), #entityType = if_not_exists(#entityType, :et)',
      ExpressionAttributeNames: {
        '#spent': 'spentMicroUsd',
        '#pages': 'pages',
        '#mUsd': `usd:${run.modelId}`,
        '#mPages': `pages:${run.modelId}`,
        '#updatedAt': 'updatedAt',
        '#expiresAt': 'expiresAt',
        '#entityType': 'entityType',
      },
      ExpressionAttributeValues: {
        ':c': run.costMicroUsd,
        ':n': run.pagesBilled,
        ':now': new Date(now).toISOString(),
        ':exp': spendExpiresAt(run.month),
        ':et': 'AiSpend',
      },
      ReturnValues: 'ALL_NEW',
    }),
  );
  // The next guard read must not use a value older than our own write.
  guardCache.delete(run.month);
  const item = (out?.Attributes ?? {}) as SpendItem;
  onItem?.(item);
  return typeof item.spentMicroUsd === 'number' ? item.spentMicroUsd : run.costMicroUsd;
}

export const SPEND_THRESHOLDS = [80, 100] as const;

/**
 * Sets `alert80At` / `alert100At` once per month (data-model 2.3): for each threshold with `cap > 0` and
 * `total >= cap * t / 100`, a conditional `SET` (`attribute_not_exists`). Success logs `AiSpendThresholdCrossed`;
 * a failed condition is silent. A marker already present in `existing` is not attempted. Never throws.
 */
export async function markThresholds(
  month: string,
  totalMicroUsd: number,
  capMicroUsd: number,
  existing: SpendItem = {},
  deps: SpendDeps = {},
): Promise<void> {
  if (!(capMicroUsd > 0)) return;
  for (const t of SPEND_THRESHOLDS) {
    const attr = t === 80 ? 'alert80At' : 'alert100At';
    if (totalMicroUsd * 100 < capMicroUsd * t || existing[attr] !== undefined) continue;
    try {
      await (deps.client ?? getDocClient()).send(
        new UpdateCommand({
          TableName: deps.tableName ?? mainTableName(),
          Key: keys.aiSpend(month),
          UpdateExpression: 'SET #m = :now',
          ConditionExpression: 'attribute_not_exists(#m)',
          ExpressionAttributeNames: { '#m': attr },
          ExpressionAttributeValues: { ':now': new Date((deps.now ?? Date.now)()).toISOString() },
        }),
      );
      logger.warn('AiSpendThresholdCrossed', {
        month,
        threshold: t,
        totalMicroUsd,
        capMicroUsd,
      });
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'ConditionalCheckFailedException') continue;
      logger.error('AiSpendThresholdMarkFailed', { month, threshold: t });
    }
  }
}

/** `recordSpend` then `markThresholds` with the returned item. Marker failures are logged, never thrown. */
export async function recordSpendAndMark(
  run: SpendRun,
  capMicroUsd: number,
  deps: SpendDeps = {},
): Promise<number | undefined> {
  let item: SpendItem = {};
  const total = await recordSpend(run, deps, (i) => (item = i));
  if (total !== undefined) await markThresholds(run.month, total, capMicroUsd, item, deps);
  return total;
}

/** Test helper. */
export function resetSpendCache(): void {
  guardCache.clear();
}
