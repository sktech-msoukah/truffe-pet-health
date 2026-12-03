// ScanCompleted event and S3 scan tags [PLT-05] [PFR-009] [PFR-012] [PFR-021] [NFR-012].
// Mirrors specs/000-platform-foundation/contracts/events/scan-completed.schema.json and
// specs/000-platform-foundation/data-model.md §2.1 and §3.
import { z } from 'zod';
import { AppEnvSchema } from '../config/runtime-config.ts';

/** EventBridge `source` of the scanner events. */
export const AV_EVENT_SOURCE = 'truffe.av';

/** EventBridge `detail-type` of a finished scan. */
export const SCAN_COMPLETED_DETAIL_TYPE = 'ScanCompleted';

/** S3 object tag keys written by the scanner (data-model §2.1). */
export const SCAN_TAG = {
  STATUS: 'scan-status',
  ENGINE: 'scan-engine',
  DB: 'scan-db',
} as const;

export type ScanTagKey = (typeof SCAN_TAG)[keyof typeof SCAN_TAG];

/** Values of the `scan-status` tag and of `detail.status`. */
export const ScanStatus = {
  CLEAN: 'clean',
  INFECTED: 'infected',
  ERROR: 'error',
} as const;

export type ScanStatus = (typeof ScanStatus)[keyof typeof ScanStatus];

/** Every scan status, in contract order. */
export const SCAN_STATUSES = Object.values(ScanStatus) as [ScanStatus, ...ScanStatus[]];

export const ScanStatusSchema = z.enum(SCAN_STATUSES);

/** Prefixes of the documents bucket that are scanned (data-model §2.2). */
export const SCANNED_PREFIXES = ['uploads/', 'vault/'] as const;

export const DOCUMENTS_BUCKET_PATTERN = /^truffe-pet-health-(dev|prod)-documents-[0-9]{12}$/;

export const SCANNED_KEY_PATTERN = /^(uploads|vault)\//;

export const SCAN_ENGINE_PATTERN = /^clamav-/;

export const SCAN_DB_VERSION_PATTERN = /^daily-[0-9]+$/;

export const S3_KEY_MAX_LENGTH = 1024;

export const SCAN_SIGNATURE_MAX_LENGTH = 256;

export const ScanCompletedDetailSchema = z
  .object({
    env: AppEnvSchema,
    bucket: z.string().regex(DOCUMENTS_BUCKET_PATTERN),
    key: z.string().max(S3_KEY_MAX_LENGTH).regex(SCANNED_KEY_PATTERN),
    versionId: z.string().max(S3_KEY_MAX_LENGTH).optional(),
    status: ScanStatusSchema,
    /** Present only when status is `infected` or `error`. */
    signature: z.string().max(SCAN_SIGNATURE_MAX_LENGTH).optional(),
    engine: z.string().regex(SCAN_ENGINE_PATTERN),
    dbVersion: z.string().regex(SCAN_DB_VERSION_PATTERN),
    scannedAt: z.iso.datetime({ offset: true }),
  })
  .strict()
  .superRefine((detail, ctx) => {
    if (detail.status === ScanStatus.CLEAN && detail.signature !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['signature'],
        message: 'signature is not allowed when status is clean',
      });
    }
    // Defence in depth (CF-1): the bucket must belong to the env named in the detail.
    const bucketEnv = DOCUMENTS_BUCKET_PATTERN.exec(detail.bucket)?.[1];
    if (bucketEnv !== undefined && bucketEnv !== detail.env) {
      ctx.addIssue({
        code: 'custom',
        path: ['bucket'],
        message: 'bucket does not belong to env',
      });
    }
  });

export type ScanCompletedDetail = z.infer<typeof ScanCompletedDetailSchema>;

/** Full EventBridge entry shape as seen by rule targets (source and detail-type fixed). */
export const ScanCompletedEventSchema = z.object({
  source: z.literal(AV_EVENT_SOURCE),
  'detail-type': z.literal(SCAN_COMPLETED_DETAIL_TYPE),
  detail: ScanCompletedDetailSchema,
});

export type ScanCompletedEvent = z.infer<typeof ScanCompletedEventSchema>;
