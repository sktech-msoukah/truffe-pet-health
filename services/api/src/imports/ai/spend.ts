// Spend counter and guard (D18, CL-31, data-model 2.7 R-4) [NFR-027] [NFR-031].
// `AISPEND#<yyyy-mm>/TOTAL`: one `ADD` per worker run with the run totals, flat per-model attributes
// `usd:<modelId>` / `pages:<modelId>` (no nested map: `ADD` on a missing map path fails). The write is skipped when
// no page was billed. The guard read is eventually consistent and cached 60 s.
import { GetCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';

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

/** Adds the totals of one worker run. Returns false (no write) when no page was billed. */
export async function recordSpend(run: SpendRun, deps: SpendDeps = {}): Promise<boolean> {
  if (run.pagesBilled <= 0) return false;
  const now = (deps.now ?? Date.now)();
  await (deps.client ?? getDocClient()).send(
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
    }),
  );
  // The next guard read must not use a value older than our own write.
  guardCache.delete(run.month);
  return true;
}

/** Test helper. */
export function resetSpendCache(): void {
  guardCache.clear();
}
