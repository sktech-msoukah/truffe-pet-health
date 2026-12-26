// `CONFIG#app/CURRENT` limits of 003 and 006 (`storageQuotaBytes`) (plan D3, data-model.md section 2.7) [FR-057] [FR-060] [NFR-010].
// Cached 60 s per container; a REFUSAL based on a cached value always re-reads uncached first (`withFreshLimit`),
// so a limit an operator just raised is seen before the user is told no.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { DEFAULT_STORAGE_QUOTA_BYTES } from '@truffe-pet-health/shared/documents/limits';
import { PETS_DEFAULTS } from '@truffe-pet-health/shared/pets/limits';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { getDocClient, mainTableName } from './ddb.ts';

export interface AppLimits {
  maxActivePets: number;
  maxWeightEntriesPerPet: number;
  /** 006 (CL-08): the per-account document storage quota in bytes (default 500 MB). */
  storageQuotaBytes: number;
}

let cached: { limits: AppLimits; at: number } | undefined;

const positiveInt = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback;

async function readLimits(): Promise<AppLimits> {
  const out = await getDocClient().send(
    new GetCommand({ TableName: mainTableName(), Key: keys.appConfig(), ConsistentRead: true }),
  );
  const item = out.Item as Record<string, unknown> | undefined;
  return {
    maxActivePets: positiveInt(item?.maxActivePets, PETS_DEFAULTS.maxActivePets),
    maxWeightEntriesPerPet: positiveInt(
      item?.maxWeightEntriesPerPet,
      PETS_DEFAULTS.maxWeightEntriesPerPet,
    ),
    storageQuotaBytes: positiveInt(item?.storageQuotaBytes, DEFAULT_STORAGE_QUOTA_BYTES),
  };
}

/** Limits, cached 60 s; `{ fresh: true }` bypasses and refreshes the cache. */
export async function getAppLimits(options: { fresh?: boolean } = {}): Promise<AppLimits> {
  const now = Date.now();
  if (
    options.fresh !== true &&
    cached !== undefined &&
    now - cached.at < PETS_DEFAULTS.configCacheSeconds * 1000
  ) {
    return cached.limits;
  }
  const limits = await readLimits();
  cached = { limits, at: now };
  return limits;
}

export interface FreshLimitResult {
  allowed: boolean;
  /** The limits the final decision was based on (fresh when the cached check refused). */
  limits: AppLimits;
}

/**
 * Runs `check(limits)` (true = allowed) on the cached limits. When it refuses, re-reads uncached and decides again:
 * the caller throws `LimitReachedError` only when `allowed` is false here.
 */
export async function withFreshLimit(
  check: (limits: AppLimits) => boolean | Promise<boolean>,
): Promise<FreshLimitResult> {
  const first = await getAppLimits();
  if (await check(first)) return { allowed: true, limits: first };
  const fresh = await getAppLimits({ fresh: true });
  return { allowed: await check(fresh), limits: fresh };
}

/** Test helper: drops the cache. */
export const resetAppLimitsCache = (): void => {
  cached = undefined;
};
