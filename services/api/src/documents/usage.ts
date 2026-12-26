// Storage usage (006-I, CL-08) [FR-120] [NFR-034]: `COUNTERS.storageBytesUsed` (eventually consistent) and the quota of
// `CONFIG#app` (cached 60 s; a refusal always re-reads it uncached, see `uploads.ts`).
import type { StorageUsage } from '@truffe-pet-health/shared/api/documents';
import { getAppLimits } from '../platform/app-config.ts';
import { readStorageUsedBytes } from './repository.ts';

export async function getStorageUsage(sub: string): Promise<StorageUsage> {
  const [usedBytes, limits] = await Promise.all([readStorageUsedBytes(sub, false), getAppLimits()]);
  return { usedBytes: Math.max(0, Math.trunc(usedBytes)), quotaBytes: limits.storageQuotaBytes };
}
