// Rate limits and constants of 002 (spec CL-23, plan "Configuration") [NFR-011] [FR-021] [FR-215].
import type { RateLimit } from '../identity/limits.ts';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const ACCOUNT_LIMITS = {
  emailChange: { limit: 5, windowSec: HOUR }, // scope email-change-sub
  emailVerify: { limit: 5, windowSec: 15 * MINUTE }, // scope email-verify-sub
  deletion: { limit: 5, windowSec: 15 * MINUTE }, // scope deletion-sub
  acceptances: { limit: 10, windowSec: 15 * MINUTE }, // scope acceptances-sub
  preferences: { limit: 30, windowSec: 15 * MINUTE }, // scope preferences-sub
  adminSearch: { limit: 60, windowSec: HOUR }, // scope admin-search-sub
  adminWrite: { limit: 60, windowSec: HOUR }, // scope admin-write-sub
  adminRead: { limit: 600, windowSec: HOUR }, // scope admin-read-sub
} as const satisfies Record<string, RateLimit>;

/** Rate-limit scope names (RateLimitWindow PK) of 002. */
export const ACCOUNT_RATE_SCOPES = {
  emailChange: 'email-change-sub',
  emailVerify: 'email-verify-sub',
  deletion: 'deletion-sub',
  acceptances: 'acceptances-sub',
  preferences: 'preferences-sub',
  adminSearch: 'admin-search-sub',
  adminWrite: 'admin-write-sub',
  adminRead: 'admin-read-sub',
} as const;

export const ACCOUNT_CONSTANTS = {
  /** An export stays downloadable this long after it became ready (FR-021). */
  exportAvailabilityDays: 7,
  /** One export per user per this many hours (FR-022). */
  exportGateHours: 24,
  /** Exports listed at most (contract). */
  exportListMax: 7,
  /** Presigned download URL lifetime. */
  exportDownloadUrlSeconds: 300,
  /** Inactivity before the warning (FR-215). */
  inactivityMonths: 36,
  /** Days between the warning and the purge. */
  inactivityNoticeDays: 30,
  /** Failed notices before the purge is scheduled anyway. */
  inactivityNoticeMaxAttempts: 7,
  /** Legal campaign: users per run and emails per second. */
  campaignBatchSize: 2000,
  campaignRatePerSecond: 10,
  /** Staff guard cache (CL-16). */
  staffCacheSeconds: 60,
  /** Audit viewer range and page limits (CL-21). */
  auditMaxRangeDays: 31,
  auditDefaultRangeDays: 7,
  auditDefaultLimit: 50,
  auditMaxLimit: 100,
  /** Support deletion reason and role limits. */
  reasonMin: 3,
  reasonMax: 500,
  displayNameMax: 80,
  /** Purge worker time budget per call (ms) and job guard (ms). */
  purgeSliceMs: 45_000,
  jobBudgetMs: 8 * MINUTE * 1000,
} as const;

export const ACCOUNT_DAY_SECONDS = DAY;
