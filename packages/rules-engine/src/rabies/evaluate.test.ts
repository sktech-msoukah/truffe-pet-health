import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { EVALUATE_RABIES_MARKER, evaluateRabies, registerRabiesEvaluator } from './evaluate.ts';
import type { EngineVersion, RabiesFacts } from '../types.ts';

const content = RulesVersionContentSchema.parse(
  JSON.parse(readFileSync(new URL('../../seed/eu-internal-2026.1.json', import.meta.url), 'utf8')),
);
const version: EngineVersion = {
  packId: 'eu-internal',
  version: '2026.1',
  selection: 'effective',
  effectiveFrom: '2026-04-22',
  content,
};
const facts: RabiesFacts = {
  species: 'dog',
  birthDate: '2025-10-01',
  identification: { type: 'microchip', date: '2026-01-10' },
  vaccinations: [{ recordId: 'rec-1', date: '2026-03-01', validUntil: '2027-02-28' }],
};

describe('evaluateRabies', () => {
  it('[NFR-032] registers the init-time marker checked by the bundle check (T036)', () => {
    expect(EVALUATE_RABIES_MARKER).toBe('rules-engine.evaluate-rabies');
    expect(registerRabiesEvaluator()).toBe(EVALUATE_RABIES_MARKER);
  });

  it('[FR-152] answers valid with the dates and the rules used', () => {
    const r = evaluateRabies(facts, version, { date: '2026-11-28', today: '2026-11-28' });
    expect(r).toMatchObject({
      status: 'valid',
      validUntil: '2027-02-28',
      daysLeft: 92,
      vaccinationId: 'rec-1',
    });
    expect(r.rules).toMatchObject({ version: '2026.1', stale: true, lastVerifiedOn: null });
    expect(r.rules?.ruleCodes).toHaveLength(6);
  });

  it('[FR-152] answers unknown/rules_unavailable without a version', () => {
    const r = evaluateRabies(facts, null, { date: '2026-11-28', today: '2026-11-28' });
    expect(r).toMatchObject({ status: 'unknown', missing: ['rules_unavailable'], rules: null });
  });

  it('[FR-152] is pure: the facts are not modified and the result is repeatable', () => {
    const copy = structuredClone(facts);
    const a = evaluateRabies(facts, version, { date: '2026-11-28', today: '2026-11-28' });
    const b = evaluateRabies(facts, version, { date: '2026-11-28', today: '2026-11-28' });
    expect(facts).toEqual(copy);
    expect(a).toEqual(b);
  });

  it('[FR-153] a tattoo without a date is invalid on RULE-ID-1', () => {
    const r = evaluateRabies(
      { ...facts, identification: { type: 'tattoo', date: null } },
      version,
      { date: '2026-11-28', today: '2026-11-28' },
    );
    expect(r).toMatchObject({ status: 'invalid', failedRule: 'RULE-ID-1' });
    expect(r.checks[0]?.explanationKey).toBe('check.RULE-ID-1.fail_tattoo_no_date');
  });

  it('[FR-152] a chip without a date passes RULE-ID-1 and leaves RULE-RAB-1 unknown', () => {
    const r = evaluateRabies(
      { ...facts, identification: { type: 'microchip', date: null } },
      version,
      { date: '2026-11-28', today: '2026-11-28' },
    );
    expect(r.checks[0]).toMatchObject({ ruleCode: 'RULE-ID-1', status: 'pass' });
    expect(r.missing).toEqual(['identification_date']);
  });

  it('[FR-153] reports both missing data when neither date is known', () => {
    const r = evaluateRabies(
      { ...facts, birthDate: null, identification: { type: 'microchip', date: null } },
      version,
      { date: '2026-11-28', today: '2026-11-28' },
    );
    expect(r.missing).toEqual(['identification_date', 'birth_date']);
  });
});
