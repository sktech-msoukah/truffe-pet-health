// [FR-200] [FR-201] `supportsContent` (spec 009 CL-02, CL-21): engine major and exactly the known rule codes.
import { describe, expect, it } from 'vitest';
import seed from '../seed/eu-internal-2026.1.json';
import { RULE_CODES, RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { ENGINE_MAJOR } from './index.ts';
import { supportsContent } from './supports.ts';

const content = RulesVersionContentSchema.parse(seed);

describe('supportsContent', () => {
  it('[FR-200] accepts the seed (engineMajor = ENGINE_MAJOR, every known rule code)', () => {
    expect(content.engineMajor).toBe(ENGINE_MAJOR);
    expect(supportsContent(content)).toBe(true);
  });

  it('[FR-201] refuses another engine major (engine_incompatible)', () => {
    expect(supportsContent({ ...content, engineMajor: ENGINE_MAJOR + 1 })).toBe(false);
    expect(supportsContent({ ...content, engineMajor: 0 })).toBe(false);
  });

  it('[FR-200] refuses a missing rule code', () => {
    const { 'RULE-NB-1': _dropped, ...rules } = content.rules;
    expect(supportsContent({ engineMajor: ENGINE_MAJOR, rules })).toBe(false);
  });

  it('[FR-200] refuses an unknown rule code, even with every known one present', () => {
    const rules = { ...content.rules, 'RULE-NEW-1': {} };
    expect(Object.keys(rules)).toHaveLength(RULE_CODES.length + 1);
    expect(supportsContent({ engineMajor: ENGINE_MAJOR, rules })).toBe(false);
  });

  it('[FR-200] refuses the same number of codes when one is not known', () => {
    const { 'RULE-NB-1': nb, ...rest } = content.rules;
    expect(
      supportsContent({ engineMajor: ENGINE_MAJOR, rules: { ...rest, 'RULE-NEW-1': nb } }),
    ).toBe(false);
  });
});
