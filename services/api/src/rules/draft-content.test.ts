// Pure helpers of the draft routes (009 CL-17, CL-18) [FR-200] [FR-202].
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { describe, expect, it } from 'vitest';
import { assignVersionId, diffContent, packContent } from './draft-content.ts';
import { SEED } from './test-helpers.ts';

describe('assignVersionId', () => {
  it('[CL-17] 1 + the highest n of the year, over every used id', () => {
    expect(assignVersionId([], '2027')).toBe('2027.1');
    expect(assignVersionId(['2026.1', '2027.1', '2027.3'], '2027')).toBe('2027.4');
    expect(assignVersionId(['2026.9'], '2027')).toBe('2027.1');
    expect(assignVersionId(['2027.9'], '2027')).toBe('2027.10');
  });

  it('[CL-17] the preferred (seed) id wins only while unused', () => {
    expect(assignVersionId([], '2027', '2026.1')).toBe('2026.1');
    expect(assignVersionId(['2026.1'], '2026', '2026.1')).toBe('2026.2');
  });
});

describe('packContent and diffContent', () => {
  const content = RulesVersionContentSchema.parse(SEED);

  it('[FR-200] canonical checksum and a gzip smaller than the limit', () => {
    const packed = packContent(content);
    expect(packed.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(packed.gz.length).toBeLessThan(packed.bytes);
    expect(packContent(content).sha).toBe(packed.sha);
  });

  it('[CL-26] the diff names sections and rule codes, never texts', () => {
    const next = structuredClone(content);
    next.effectiveFrom = '2030-01-01';
    next.rules['RULE-RAB-3'].params.waitingDays = 30;
    expect(diffContent(content, next)).toEqual({
      sections: ['effectiveFrom', 'rules'],
      rules: ['RULE-RAB-3'],
    });
    expect(diffContent(content, content)).toEqual({ sections: [], rules: [] });
  });
});
