import { describe, expect, it } from 'vitest';
import { SUMMARY_SECTIONS, SummaryRequestSchema } from './reports.ts';
import { SUMMARY_LIMITS, SUMMARY_RATE_LIMIT, SUMMARY_RATE_SCOPE } from '../reports/limits.ts';
import { ErrorCode } from '../errors.ts';
import { ApiErrorReasonSchema } from './errors.ts';

const ok = { language: 'en', sections: ['identification', 'visits'] };

describe('[FR-177] summary request', () => {
  it('[FR-177] sections keep the FR-177 order', () => {
    expect(SUMMARY_SECTIONS).toEqual([
      'identification',
      'conditions',
      'courses',
      'vaccinations',
      'antiparasitics',
      'visits',
      'contacts',
    ]);
  });
  it('[FR-177] accepts a valid request and all periods', () => {
    expect(SummaryRequestSchema.safeParse(ok).success).toBe(true);
    for (const p of [3, 6, 12, 24, 'all'])
      expect(SummaryRequestSchema.safeParse({ ...ok, visitsPeriodMonths: p }).success).toBe(true);
    expect(SummaryRequestSchema.safeParse({ ...ok, visitsPeriodMonths: 5 }).success).toBe(false);
  });
  it('[FR-177] rejects empty, duplicate and unknown sections and unknown keys', () => {
    expect(SummaryRequestSchema.safeParse({ ...ok, sections: [] }).success).toBe(false);
    const empty = SummaryRequestSchema.safeParse({ ...ok, sections: [] });
    expect(empty.success).toBe(false);
    if (!empty.success) {
      expect(empty.error.issues).toContainEqual(
        expect.objectContaining({ code: 'too_small', path: ['sections'] }),
      );
    }
    expect(SummaryRequestSchema.safeParse({ ...ok, sections: ['visits', 'visits'] }).success).toBe(
      false,
    );
    expect(SummaryRequestSchema.safeParse({ ...ok, sections: ['photo'] }).success).toBe(false);
    expect(SummaryRequestSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(SummaryRequestSchema.safeParse({ sections: ['visits'] }).success).toBe(false);
    expect(SummaryRequestSchema.safeParse({ ...ok, language: 'de' }).success).toBe(false);
  });
  it('[FR-178] owner block is strict and sanitised', () => {
    const r = SummaryRequestSchema.safeParse({
      ...ok,
      owner: { name: ' Léa\u202E ', phone: '+33 6 12 34 56 78' },
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.owner?.name).toBe('Léa');
    expect(SummaryRequestSchema.safeParse({ ...ok, owner: { name: 'A' } }).success).toBe(false);
    expect(
      SummaryRequestSchema.safeParse({ ...ok, owner: { name: 'a'.repeat(81), phone: '123' } })
        .success,
    ).toBe(false);
    expect(
      SummaryRequestSchema.safeParse({ ...ok, owner: { name: 'A', phone: '12' } }).success,
    ).toBe(false);
  });
  it('[NFR-011] limits, rate scope and error additions', () => {
    expect(SUMMARY_LIMITS.maxRowsPerSection).toBe(200);
    expect(SUMMARY_LIMITS.maxTextChars).toBe(2000);
    expect(SUMMARY_LIMITS.maxPdfBytes).toBe(4 * 1024 * 1024);
    expect(SUMMARY_RATE_SCOPE).toBe('summary-pdf-sub');
    expect(SUMMARY_RATE_LIMIT).toMatchObject({ max: 20, windowSeconds: 3600, failOpen: false });
    expect(ErrorCode.UNSUPPORTED_MEDIA_TYPE).toBe('UNSUPPORTED_MEDIA_TYPE');
    for (const r of ['summary_too_large', 'rate_limit_store_unavailable'])
      expect(ApiErrorReasonSchema.safeParse(r).success).toBe(true);
  });
});
