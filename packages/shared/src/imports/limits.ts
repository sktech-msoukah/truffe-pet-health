// Limits, statuses, reasons, timings and rate limits of 007 AI import and review (CL-02, CL-04, CL-05, CL-26, CL-30)
// [FR-123] [FR-126] [FR-133] [NFR-011] [NFR-016].
import { DOCUMENT_LIMITS } from '../documents/limits.ts';
import type { RateLimit } from '../identity/limits.ts';
import { TTL_SECONDS } from '../model/keys.ts';

const HOUR = 3600;

/** Upload types of an import: the 006 declared types (JPEG, PNG, WebP, HEIC/HEIF, PDF). */
export {
  DOCUMENT_DECLARED_MIMES as IMPORT_DECLARED_MIMES,
  type DocumentDeclaredMime as ImportDeclaredMime,
} from '../documents/limits.ts';

export const IMPORT_LIMITS = {
  /** Files per import, uploads and vault documents together (CL-02). */
  maxFiles: 10,
  /** Pages per import in total, checked at create (estimate) and after preparation (real count). */
  maxPagesTotal: 30,
  /** Pages of one PDF: the vault limit, because kept originals go to the vault. */
  maxPdfPages: DOCUMENT_LIMITS.maxPdfPages,
  minFileBytes: DOCUMENT_LIMITS.minFileBytes,
  maxFileBytes: DOCUMENT_LIMITS.maxFileBytes,
  /** Pet groups of one import (CL-14). */
  maxGroups: 10,
  /** Sanitised file label. */
  labelMax: DOCUMENT_LIMITS.titleMax,
  /** Longest edge of a page rendition sent to the extractor, and its WebP quality (CL-05). */
  pageMaxEdge: 1568,
  pageWebpQuality: 85,
  /** Stored size caps of the partition items (data-model 007 section 2). */
  proposalMaxBytes: 6 * 1024,
  pageResultMaxBytes: 20 * 1024,
} as const;

export const IMPORT_STATUSES = [
  'draft',
  'queued',
  'processing',
  'ready_for_review',
  'partially_completed',
  'failed',
  'confirming',
  'confirmed',
  'discarded',
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

export const IMPORT_FILE_STATUSES = [
  'uploading',
  'checking',
  'queued',
  'processing',
  'done',
  'failed',
] as const;
export type ImportFileStatus = (typeof IMPORT_FILE_STATUSES)[number];

/** Reasons of a `failed` import (CL-26). */
export const IMPORT_FAIL_REASONS = [
  'all_files_failed',
  'too_many_pages',
  'upload_missing',
  'processing_timeout',
] as const;
export type ImportFailReason = (typeof IMPORT_FAIL_REASONS)[number];

/** Reasons of a `failed` file (CL-05, CL-26; data-model 2.2). */
export const IMPORT_FILE_REASONS = [
  'malware_detected',
  'scan_failed',
  'password_protected',
  'unsupported_format',
  'corrupted',
  'empty_file',
  'file_too_large',
  'image_too_large',
  'too_many_pages',
  'upload_missing',
  'all_pages_failed',
] as const;
export type ImportFileReason = (typeof IMPORT_FILE_REASONS)[number];

/** Reasons of a failed page (CL-26). */
export const IMPORT_PAGE_FAIL_REASONS = [
  'ai_unavailable',
  'ai_timeout',
  'ai_invalid_output',
] as const;
export type ImportPageFailReason = (typeof IMPORT_PAGE_FAIL_REASONS)[number];

/** Statuses in which an import is in flight for the stale check (D20). */
export const IMPORT_IN_FLIGHT_STATUSES = ['queued', 'processing'] as const;
/** Statuses shown on the dashboard card (CL-29). */
export const IMPORT_PENDING_STATUSES = [
  'ready_for_review',
  'partially_completed',
  'confirming',
] as const;
/** Statuses that refuse discard (CL-25). */
export const IMPORT_NO_DISCARD_STATUSES = ['confirming', 'confirmed'] as const;

export const IMPORT_TIMING = {
  /** Presigned POST validity (006 D5 rules). */
  postExpirySeconds: 600,
  /** Presigned GET validity of review pages (CL-17). */
  viewUrlSeconds: 300,
  /** META of a draft import expires after 1 day; unconfirmed items after 30 days; discarded tombstone 1 day. */
  draftTtlSeconds: TTL_SECONDS.importDraft,
  unconfirmedTtlSeconds: TTL_SECONDS.unconfirmedImport,
  confirmedChildrenTtlSeconds: TTL_SECONDS.confirmedImportChildren,
  discardedTtlSeconds: TTL_SECONDS.importDraft,
  /** No progress for this long in `queued`/`processing` reads as `failed: processing_timeout` (CL-26, D20). */
  staleAfterMs: 20 * 60_000,
  /** Client polling (CL-04): every 3 s for the first minute, then every 10 s, stop after 10 minutes. */
  pollFastMs: 3000,
  pollFastWindowMs: 60_000,
  pollSlowMs: 10_000,
  pollStopMs: 600_000,
  /** Per-page retries and backoff (CL-26): 3 retries, 1 s, 4 s, 10 s with full jitter. */
  pageRetries: 3,
  pageBackoffMs: [1000, 4000, 10_000] as const,
  /** Model call timeout (CL-26, CL-31). */
  pageCallTimeoutMs: 60_000,
  /** Confirm request budget before answering 202, and the client re-post loop (CL-23, T016). */
  confirmBudgetMs: 7000,
  confirmMaxPosts: 20,
  confirmRepostMs: 1000,
  /** Estimated-page checks and debounce of the review autosave (CL-24). */
  autosaveDebounceMs: 800,
} as const;

/** Rate-limit scope names (RateLimitWindow PK) of 007 (CL-30). */
export const IMPORT_RATE_SCOPES = {
  createPerAccount: 'imports-create-sub',
  createPerIp: 'imports-create-ip',
  writePerAccount: 'imports-write-sub',
  confirmPerAccount: 'imports-confirm-sub',
} as const;

export const IMPORT_RATE_LIMITS = {
  createPerAccount: { limit: 20, windowSec: HOUR },
  createPerIp: { limit: 40, windowSec: HOUR },
  writePerAccount: { limit: 900, windowSec: HOUR },
  confirmPerAccount: { limit: 30, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;

/** API Gateway throttle of `POST /v1/imports` (CL-30). */
export const IMPORT_CREATE_THROTTLE = { rate: 2, burst: 5 } as const;

/** Limit names carried by `LIMIT_REACHED` (CL-02, CL-15, CL-27, CL-30). */
export const IMPORT_LIMIT_NAMES = [
  'monthly_imports',
  'import_files',
  'import_pages',
  'active_pets',
  'storage_quota',
] as const;
export type ImportLimitName = (typeof IMPORT_LIMIT_NAMES)[number];

/** Pet-group identifiers `g1` to `g10` (CL-01). */
export function groupId(index: number): string {
  if (!Number.isInteger(index) || index < 1 || index > IMPORT_LIMITS.maxGroups) {
    throw new RangeError('group index out of range');
  }
  return `g${index}`;
}
export const GROUP_ID_PATTERN = /^g([1-9]|10)$/;

/** True when `value` is a valid pet-group identifier. */
export function isGroupId(value: string): boolean {
  return GROUP_ID_PATTERN.test(value);
}

/** Outcome of the client or server count check against the file and page limits (CL-02). */
export type ImportCountCheck =
  { ok: true } | { ok: false; limit: 'import_files' | 'import_pages'; max: number };

/**
 * Checks file and page counts. `pages` entries are page counts per file; `null` means "unknown" (a PDF whose count
 * cannot be estimated) and is counted as 1 here: the server decides after preparation.
 */
export function checkImportCounts(pages: readonly (number | 'unknown' | null)[]): ImportCountCheck {
  if (pages.length > IMPORT_LIMITS.maxFiles) {
    return { ok: false, limit: 'import_files', max: IMPORT_LIMITS.maxFiles };
  }
  const total = pages.reduce<number>((sum, n) => sum + (typeof n === 'number' ? n : 1), 0);
  if (total > IMPORT_LIMITS.maxPagesTotal) {
    return { ok: false, limit: 'import_pages', max: IMPORT_LIMITS.maxPagesTotal };
  }
  return { ok: true };
}
