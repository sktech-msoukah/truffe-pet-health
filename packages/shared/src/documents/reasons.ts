// Document statuses and rejection reasons (CL-04, CL-05, CL-06, data-model.md section 2.1) [FR-119].
export const DOCUMENT_STATUSES = [
  'pending_upload',
  'processing',
  'available',
  'rejected',
  'deleting',
] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

/** Reasons the processor stores on a `rejected` document. */
export const DOCUMENT_STORED_REASONS = [
  'infected',
  'scan_error',
  'unsupported_format',
  'empty_file',
  'corrupted',
  'password_protected',
  'too_many_pages',
  'image_too_large',
  'quota_exceeded',
  'pet_unavailable',
] as const;
export type DocumentStoredReason = (typeof DOCUMENT_STORED_REASONS)[number];

/** `processing_failed` is derived at read time (a `processing` item older than 15 minutes), never stored. */
export const DOCUMENT_REASONS = [...DOCUMENT_STORED_REASONS, 'processing_failed'] as const;
export type DocumentReason = (typeof DOCUMENT_REASONS)[number];

/** A `processing` document older than this is shown as rejected `processing_failed`. */
export const PROCESSING_FAILED_AFTER_SECONDS = 15 * 60;

export function isDocumentReason(value: unknown): value is DocumentReason {
  return typeof value === 'string' && (DOCUMENT_REASONS as readonly string[]).includes(value);
}

/** i18n key of the user-facing text of a reason (`documents` namespace, CL-06 texts). */
export function documentReasonKey(reason: DocumentReason): string {
  return `documents.reasons.${reason}`;
}

/**
 * Derives the displayed status and reason: a `processing` document older than 15 minutes reads as
 * `rejected: processing_failed`. `nowMs` and `processingStartedAtMs` are epoch milliseconds.
 */
export function deriveDocumentState(
  item: { status: DocumentStatus; reason?: DocumentReason; processingStartedAtMs?: number },
  nowMs: number,
): { status: DocumentStatus; reason?: DocumentReason } {
  if (
    item.status === 'processing' &&
    item.processingStartedAtMs !== undefined &&
    nowMs - item.processingStartedAtMs > PROCESSING_FAILED_AFTER_SECONDS * 1000
  ) {
    return { status: 'rejected', reason: 'processing_failed' };
  }
  return item.reason === undefined
    ? { status: item.status }
    : { status: item.status, reason: item.reason };
}
