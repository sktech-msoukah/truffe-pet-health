import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STORAGE_QUOTA_BYTES,
  DOCUMENT_DECLARED_MIMES,
  DOCUMENT_LIMITS,
  DOCUMENT_RATE_LIMITS,
  DOCUMENT_RATE_SCOPES,
  DOCUMENT_STORED_MIMES,
  DOCUMENT_MAX_PAGES,
  PROCESSING_FAILED_AFTER_MS,
  PROCESSING_TAKEOVER_AFTER_MS,
} from './limits.ts';
import { DOC_TYPES } from './doc-types.ts';
import { DOCUMENT_REASONS, deriveDocumentState } from './reasons.ts';
import { CONTACT_LIMITS, CONTACT_RATE_LIMITS, CONTACT_RATE_SCOPES } from '../contacts/limits.ts';

describe('document limits', () => {
  it('[FR-114] [FR-118] T002 page cap and processing timings derive from existing constants', () => {
    expect(DOCUMENT_MAX_PAGES).toBe(20);
    expect(DOCUMENT_MAX_PAGES).toBe(DOCUMENT_LIMITS.maxPdfPages);
    expect(PROCESSING_FAILED_AFTER_MS).toBe(15 * 60_000);
    expect(PROCESSING_TAKEOVER_AFTER_MS).toBe(5 * 60_000);
  });

  it('[FR-114] [FR-118] T002 page cap and processing timings derive from the existing constants', () => {
    expect(DOCUMENT_MAX_PAGES).toBe(20);
    expect(DOCUMENT_MAX_PAGES).toBe(DOCUMENT_LIMITS.maxPdfPages);
    expect(PROCESSING_FAILED_AFTER_MS).toBe(15 * 60_000);
    expect(PROCESSING_TAKEOVER_AFTER_MS).toBe(5 * 60_000);
  });

  it('[FR-114] [FR-120] constants follow CL-02 and CL-08', () => {
    expect(DOCUMENT_LIMITS.maxFileBytes).toBe(10_485_760);
    expect(DOCUMENT_LIMITS.maxFilesPerUpload).toBe(10);
    expect(DOCUMENT_LIMITS.maxPdfPages).toBe(20);
    expect(DOCUMENT_LIMITS.maxImagePixels).toBe(50_000_000);
    expect(DEFAULT_STORAGE_QUOTA_BYTES).toBe(524_288_000);
    expect(DOCUMENT_LIMITS.maxLinksPerRecord).toBe(20);
    expect(DOCUMENT_LIMITS.maxLinksPerDocument).toBe(20);
    expect([...DOCUMENT_DECLARED_MIMES]).toContain('image/heic');
    expect([...DOCUMENT_STORED_MIMES]).not.toContain('image/heic');
  });
  it('[FR-115] eight document types', () => {
    expect(DOC_TYPES).toHaveLength(8);
    expect(DOC_TYPES).toContain('official_proof');
  });
  it('[NFR-011] rate limits and scopes follow CL-20', () => {
    expect(DOCUMENT_RATE_LIMITS.uploadPerAccount).toEqual({ limit: 30, windowSec: 3600 });
    expect(DOCUMENT_RATE_LIMITS.uploadPerIp).toEqual({ limit: 60, windowSec: 3600 });
    expect(DOCUMENT_RATE_LIMITS.writePerAccount).toEqual({ limit: 300, windowSec: 3600 });
    expect(DOCUMENT_RATE_SCOPES.uploadPerAccount).toBe('documents-upload-sub');
    expect(CONTACT_RATE_LIMITS.writePerAccount).toEqual({ limit: 120, windowSec: 3600 });
    expect(CONTACT_RATE_SCOPES.writePerAccount).toBe('contacts-write-sub');
    expect(CONTACT_LIMITS.maxContactsPerAccount).toBe(100);
  });
  it('[FR-119] processing_failed is derived after 15 minutes, never stored', () => {
    expect(DOCUMENT_REASONS).toContain('processing_failed');
    const t0 = 1_000_000;
    expect(
      deriveDocumentState({ status: 'processing', processingStartedAtMs: t0 }, t0 + 899_000),
    ).toEqual({
      status: 'processing',
    });
    expect(
      deriveDocumentState({ status: 'processing', processingStartedAtMs: t0 }, t0 + 901_000),
    ).toEqual({
      status: 'rejected',
      reason: 'processing_failed',
    });
    expect(deriveDocumentState({ status: 'rejected', reason: 'infected' }, t0)).toEqual({
      status: 'rejected',
      reason: 'infected',
    });
  });
});
