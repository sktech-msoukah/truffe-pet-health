import { describe, expect, it } from 'vitest';
import {
  GROUP_ID_PATTERN,
  IMPORT_CREATE_THROTTLE,
  IMPORT_DECLARED_MIMES,
  IMPORT_FILE_STATUSES,
  IMPORT_LIMITS,
  IMPORT_RATE_LIMITS,
  IMPORT_RATE_SCOPES,
  IMPORT_STATUSES,
  IMPORT_TIMING,
  checkImportCounts,
  groupId,
  isGroupId,
} from './limits.ts';

describe('[FR-123] import limits (CL-02)', () => {
  it('[FR-123] 10 files, 30 pages, 20 pages per PDF, 10 MiB', () => {
    expect(IMPORT_LIMITS.maxFiles).toBe(10);
    expect(IMPORT_LIMITS.maxPagesTotal).toBe(30);
    expect(IMPORT_LIMITS.maxPdfPages).toBe(20);
    expect(IMPORT_LIMITS.maxFileBytes).toBe(10_485_760);
    expect(IMPORT_LIMITS.pageMaxEdge).toBe(1568);
    expect(IMPORT_DECLARED_MIMES).toContain('application/pdf');
  });
  it('[FR-123] 11 files are refused before any request', () => {
    expect(checkImportCounts(Array(11).fill(1))).toEqual({
      ok: false,
      limit: 'import_files',
      max: 10,
    });
    expect(checkImportCounts(Array(10).fill(1))).toEqual({ ok: true });
  });
  it('[FR-123] 31 estimated pages are refused, unknown counts as one page', () => {
    expect(checkImportCounts([20, 11])).toEqual({ ok: false, limit: 'import_pages', max: 30 });
    expect(checkImportCounts([20, 10])).toEqual({ ok: true });
    expect(checkImportCounts([29, 'unknown'])).toEqual({ ok: true });
    expect(checkImportCounts([29, null, 'unknown'])).toEqual({
      ok: false,
      limit: 'import_pages',
      max: 30,
    });
  });
});

describe('[FR-126] statuses, timings and rate limits', () => {
  it('[FR-126] statuses match CL-04', () => {
    expect(IMPORT_STATUSES).toHaveLength(9);
    expect(IMPORT_FILE_STATUSES).toEqual([
      'uploading',
      'checking',
      'queued',
      'processing',
      'done',
      'failed',
    ]);
  });
  it('[FR-126] polling, retry and stale timings', () => {
    expect(IMPORT_TIMING.pollFastMs).toBe(3000);
    expect(IMPORT_TIMING.pollSlowMs).toBe(10_000);
    expect(IMPORT_TIMING.pollStopMs).toBe(600_000);
    expect(IMPORT_TIMING.staleAfterMs).toBe(20 * 60_000);
    expect(IMPORT_TIMING.pageBackoffMs).toEqual([1000, 4000, 10_000]);
    expect(IMPORT_TIMING.pageRetries).toBe(IMPORT_TIMING.pageBackoffMs.length);
    expect(IMPORT_TIMING.draftTtlSeconds).toBe(86_400);
    expect(IMPORT_TIMING.postExpirySeconds).toBe(600);
  });
  it('[NFR-011] rate scopes and limits (CL-30)', () => {
    expect(IMPORT_RATE_LIMITS.createPerAccount).toEqual({ limit: 20, windowSec: 3600 });
    expect(IMPORT_RATE_LIMITS.createPerIp.limit).toBe(40);
    expect(IMPORT_RATE_LIMITS.writePerAccount.limit).toBe(900);
    expect(IMPORT_RATE_LIMITS.confirmPerAccount.limit).toBe(30);
    expect(Object.values(IMPORT_RATE_SCOPES)).toEqual([
      'imports-create-sub',
      'imports-create-ip',
      'imports-write-sub',
      'imports-confirm-sub',
    ]);
    expect(IMPORT_CREATE_THROTTLE).toEqual({ rate: 2, burst: 5 });
  });
  it('[FR-132] group ids g1 to g10', () => {
    expect(groupId(1)).toBe('g1');
    expect(groupId(10)).toBe('g10');
    expect(() => groupId(0)).toThrow(RangeError);
    expect(() => groupId(11)).toThrow(RangeError);
    expect(isGroupId('g7')).toBe(true);
    expect(isGroupId('g11')).toBe(false);
    expect(isGroupId('g0')).toBe(false);
    expect(GROUP_ID_PATTERN.test('x1')).toBe(false);
  });
});
