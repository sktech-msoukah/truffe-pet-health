// [FR-168] [FR-200] [FR-201] [NFR-023] limits of the rules engine.
import { describe, expect, it } from 'vitest';
import {
  RULES_CATALOG_CACHE_MS,
  RULES_LIMITS,
  RULES_PARAM_BOUNDS,
  RULES_RATE_LIMITS,
  RULES_RATE_SCOPES,
  RULES_VERSION_ID_PATTERN,
} from './limits.ts';

describe('[FR-200] rules limits', () => {
  it('[FR-200] version id pattern', () => {
    expect(RULES_VERSION_ID_PATTERN.test('2026.1')).toBe(true);
    expect(RULES_VERSION_ID_PATTERN.test('2026.0012')).toBe(true);
    expect(RULES_VERSION_ID_PATTERN.test('2026.12345')).toBe(false);
    expect(RULES_VERSION_ID_PATTERN.test('26.1')).toBe(false);
  });

  it('[FR-200] text, justification, source, note bounds and content cap', () => {
    expect(RULES_LIMITS.textMax).toBe(2000);
    expect(RULES_LIMITS.justificationMin).toBe(10);
    expect(RULES_LIMITS.justificationMax).toBe(1000);
    expect(RULES_LIMITS.sourceMin).toBe(3);
    expect(RULES_LIMITS.sourceMax).toBe(200);
    expect(RULES_LIMITS.countryZonesMax).toBe(300);
    expect(RULES_LIMITS.noteMax).toBe(500);
    expect(RULES_LIMITS.linkUrlMax).toBe(500);
    expect(RULES_LIMITS.contentMaxCompressedBytes).toBe(300 * 1024);
    expect(RULES_PARAM_BOUNDS.waitingDays).toEqual({ min: 0, max: 90 });
  });

  it('[NFR-011] rate scopes and limits (CL-27)', () => {
    expect(RULES_RATE_SCOPES).toEqual({
      adminWriteSub: 'rules-admin-write-sub',
      runSub: 'rules-run-sub',
    });
    expect(RULES_RATE_LIMITS.adminWriteSub).toEqual({ limit: 60, windowSec: 3600 });
    expect(RULES_RATE_LIMITS.runSub).toEqual({ limit: 30, windowSec: 3600 });
  });

  it('[FR-157] catalogue cache is 10 s', () => {
    expect(RULES_CATALOG_CACHE_MS).toBe(10_000);
  });
});
