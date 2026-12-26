// Limits, timings and rate limits of 006 documents (CL-02, CL-03, CL-04, CL-07, CL-08, CL-10, CL-20) [FR-114] [FR-120] [NFR-011].
import type { RateLimit } from '../identity/limits.ts';
import { PROCESSING_FAILED_AFTER_SECONDS } from './reasons.ts';

const HOUR = 3600;

/** Declared types accepted by the upload request (HEIC/HEIF inferred client-side from the extension). */
export const DOCUMENT_DECLARED_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
] as const;
export type DocumentDeclaredMime = (typeof DOCUMENT_DECLARED_MIMES)[number];

/** Types stored in the vault (HEIC/HEIF become JPEG). */
export const DOCUMENT_STORED_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;
export type DocumentStoredMime = (typeof DOCUMENT_STORED_MIMES)[number];

export const DOCUMENT_LIMITS = {
  /** 10 MiB per file, pinned by the presigned POST `content-length-range`. */
  maxFileBytes: 10_485_760,
  minFileBytes: 1,
  maxFilesPerUpload: 10,
  maxPdfPages: 20,
  maxImagePixels: 50_000_000,
  titleMax: 120,
  notesMax: 2000,
  maxPetsPerDocument: 10,
  /** Earliest accepted `docDate`. */
  docDateMin: '1980-01-01',
  /** Record links (CL-10). */
  maxLinksPerRecord: 20,
  maxLinksPerDocument: 20,
} as const;

/** Page cap of a document (T002 name): derived from `DOCUMENT_LIMITS.maxPdfPages`, not a second value. */
export const DOCUMENT_MAX_PAGES = DOCUMENT_LIMITS.maxPdfPages;

/** A `processing` document older than this reads as `processing_failed` (T002 ms name, 15 min). */
export const PROCESSING_FAILED_AFTER_MS = PROCESSING_FAILED_AFTER_SECONDS * 1000;

/** Default of `CONFIG#app.storageQuotaBytes`: 500 MB (CL-08). */
export const DEFAULT_STORAGE_QUOTA_BYTES = 524_288_000;

export const DOCUMENT_TIMING = {
  /** Presigned POST validity. */
  postExpirySeconds: 600,
  /** Presigned GET validity for viewer pages and downloads (5 minutes, CL-09). */
  viewUrlSeconds: 300,
  /** `pending_upload` and `processing` items expire after 1 day; `rejected` after 7 days. */
  pendingTtlSeconds: 86_400,
  rejectedTtlSeconds: 7 * 86_400,
  /**
   * A `processing` item older than this is taken over by a retry. It must stay above the doc-processor timeout (120 s)
   * so a live attempt is never taken over, and below the first async-retry spacing (the retries run about 1 and 3
   * minutes after a fast failure) so a transient fault is recovered by the retry. Every write of an attempt is fenced
   * on its `processingStartedAt`, so a stale attempt can never write over its successor.
   */
  processingTakeoverSeconds: 150,
  /** Client polling of the document status: every 2 s, for at most 3 minutes. */
  pollIntervalMs: 2000,
  pollMaxMs: 180_000,
  /** Cache of `storageQuotaBytes` per container; a refusal re-reads uncached first. */
  configCacheSeconds: 60,
} as const;

/** A `processing` item older than this is taken over by a retry (T002 ms name, 150 s). */
export const PROCESSING_TAKEOVER_AFTER_MS = DOCUMENT_TIMING.processingTakeoverSeconds * 1000;

/** Rendition sizes in pixels (CL-07). */
export const DOCUMENT_RENDITIONS = {
  pdfPageMaxEdge: 1600,
  imagePageMaxEdge: 2048,
  thumbMaxEdge: 256,
} as const;

/** Viewer zoom steps in percent (CL-07). */
export const DOCUMENT_ZOOM_STEPS = [100, 150, 200, 300] as const;

export const DOCUMENT_RATE_LIMITS = {
  uploadPerAccount: { limit: 30, windowSec: HOUR },
  uploadPerIp: { limit: 60, windowSec: HOUR },
  writePerAccount: { limit: 300, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;

/** Rate-limit scope names (RateLimitWindow PK) of 006 documents. */
export const DOCUMENT_RATE_SCOPES = {
  uploadPerAccount: 'documents-upload-sub',
  uploadPerIp: 'documents-upload-ip',
  writePerAccount: 'documents-write-sub',
} as const;
