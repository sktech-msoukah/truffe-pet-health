import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import {
  effectiveLastVerified,
  isDue,
  isStale,
  oldestLastVerified,
  rulesUsed,
} from './staleness.ts';
import type { EngineVersion } from './types.ts';

const content = RulesVersionContentSchema.parse(
  JSON.parse(readFileSync(new URL('../seed/eu-internal-2026.1.json', import.meta.url), 'utf8')),
);
const version = (verifications?: EngineVersion['verifications']): EngineVersion => ({
  packId: 'eu-internal',
  version: '2026.1',
  selection: 'effective',
  effectiveFrom: '2026-04-22',
  content,
  verifications,
});

describe('staleness', () => {
  it('[FR-170] a rule is stale 12 months and a day after verification, not on the 12-month day', () => {
    expect(isStale('2026-04-15', '2027-04-15')).toBe(false);
    expect(isStale('2026-04-14', '2027-04-15')).toBe(true);
    expect(isStale(null, '2027-04-15')).toBe(true);
  });

  it('[FR-205] a rule is due at 6 months, not the day before', () => {
    expect(isDue('2026-10-15', '2027-04-14')).toBe(false);
    expect(isDue('2026-10-15', '2027-04-15')).toBe(true);
    expect(isDue(null, '2027-04-15')).toBe(true);
    expect(isDue('2026-08-31', '2027-02-28')).toBe(true);
  });

  it('[FR-203] the effective date is the later of the content and the re-verification', () => {
    expect(effectiveLastVerified(version(), 'RULE-RAB-3')).toBeNull();
    expect(effectiveLastVerified(version({ 'RULE-RAB-3': '2027-03-01' }), 'RULE-RAB-3')).toBe(
      '2027-03-01',
    );
    const withDate = structuredClone(content);
    withDate.rules['RULE-RAB-3'].lastVerified = { date: '2027-05-01', source: 'EUR-Lex' };
    const v = { ...version({ 'RULE-RAB-3': '2027-03-01' }), content: withDate };
    expect(effectiveLastVerified(v, 'RULE-RAB-3')).toBe('2027-05-01');
  });

  it('[FR-170] the oldest date wins and a missing one gives null', () => {
    expect(oldestLastVerified(['2026-05-01', '2026-03-01'])).toBe('2026-03-01');
    expect(oldestLastVerified(['2026-05-01', null])).toBeNull();
  });

  it('[FR-170] rulesUsed reports stale rules (seed without dates is stale)', () => {
    const r = rulesUsed(version(), ['RULE-ID-1', 'RULE-RAB-1'], '2026-11-28');
    expect(r).toMatchObject({ stale: true, lastVerifiedOn: null, version: '2026.1' });
    expect(r.staleRules).toEqual(['RULE-ID-1', 'RULE-RAB-1']);
  });
});
