// Tests of the engine result -> wire views (009 CL-01, CL-09, CL-11; OQ-13) [FR-152] [FR-154] [FR-170].
import type { RabiesEvaluation } from '@truffe-pet-health/rules-engine';
import { RabiesStatusSchema } from '@truffe-pet-health/shared/api/rules';
import { RabiesSlotSchema } from '@truffe-pet-health/shared/api/records';
import { RulesVersionContentSchema } from '@truffe-pet-health/shared/rules/version';
import { describe, expect, it } from 'vitest';
import { SEED } from './test-helpers.ts';
import { toRabiesSlot, toRabiesStatus, toRulesUsed, unknownSlot } from './view.ts';

const content = RulesVersionContentSchema.parse(SEED);

const evaluation = (over: Partial<RabiesEvaluation> = {}): RabiesEvaluation => ({
  date: '2026-06-01',
  status: 'valid',
  validFrom: '2026-05-22',
  validUntil: '2027-05-01',
  daysLeft: 334,
  missing: [],
  actions: [],
  toVerify: ['RULE-RAB-3'],
  vaccinationId: '01HZZZZZZZZZZZZZZZZZZZZR01',
  classification: { value: 'primary', source: 'computed' },
  checks: [
    {
      ruleCode: 'RULE-ID-1',
      status: 'pass',
      explanationKey: 'check.RULE-ID-1.pass',
      params: { date: '2025-02-01' },
    },
    {
      ruleCode: 'RULE-RAB-1',
      status: 'pass',
      explanationKey: 'check.RULE-RAB-1.pass',
      params: {},
      vaccinationId: '01HZZZZZZZZZZZZZZZZZZZZR01',
      counts: true,
    },
  ],
  vaccinations: [],
  rules: {
    packId: 'eu-internal',
    version: '2026.1',
    selection: 'effective',
    effectiveFrom: '2026-04-22',
    lastVerifiedOn: '2026-04-22',
    stale: false,
    staleRules: [],
    ruleCodes: ['RULE-ID-1', 'RULE-RAB-1'],
  },
  ...over,
});

const PET = '01HZZZZZZZZZZZZZZZZZZZZZ01';

describe('toRabiesStatus', () => {
  it('[FR-152] maps to the wire schema, with the legal basis in the caller language', () => {
    const fr = toRabiesStatus(PET, evaluation(), content, 'fr', '2026-06-15T10:00:00.000Z');
    const en = toRabiesStatus(PET, evaluation(), content, 'en', '2026-06-15T10:00:00.000Z');
    expect(RabiesStatusSchema.safeParse(fr).success).toBe(true);
    expect(fr.rules?.legalBasis.map((b) => b.ruleCode)).toEqual(['RULE-ID-1', 'RULE-RAB-1']);
    expect(fr.rules?.legalBasis[0]?.citations[0]).toBe(
      content.rules['RULE-ID-1'].legalBasis[0]?.citation.fr,
    );
    expect(en.rules?.legalBasis[0]?.citations[0]).toBe(
      content.rules['RULE-ID-1'].legalBasis[0]?.citation.en,
    );
    expect(fr.checks[1]).toMatchObject({
      vaccinationId: '01HZZZZZZZZZZZZZZZZZZZZR01',
      counts: true,
    });
    expect(fr.checks[0]).not.toHaveProperty('vaccinationId');
  });

  it('[FR-170] stale rules are listed only when stale', () => {
    const e = evaluation();
    const stale = toRulesUsed(
      { ...e, rules: { ...e.rules!, stale: true, staleRules: ['RULE-RAB-3'] } },
      content,
      'fr',
    );
    expect(stale).toMatchObject({ stale: true, staleRules: ['RULE-RAB-3'] });
    expect(toRulesUsed(e, content, 'fr')).not.toHaveProperty('staleRules');
  });

  it('[CL-14] no rules version gives rules null; no content gives an empty legal basis', () => {
    const none = toRabiesStatus(
      PET,
      evaluation({ status: 'unknown', rules: null, missing: ['rules_unavailable'] }),
      null,
      'fr',
      '2026-06-15T10:00:00.000Z',
    );
    expect(none.rules).toBeNull();
    expect(RabiesStatusSchema.safeParse(none).success).toBe(true);
    expect(toRulesUsed(evaluation(), null, 'fr')?.legalBasis).toEqual([]);
  });

  it('[OQ-13] never carries publisher or verifier identities', () => {
    const withBy = RulesVersionContentSchema.parse({
      ...SEED,
      rules: {
        ...(SEED.rules as Record<string, unknown>),
        'RULE-ID-1': {
          ...((SEED.rules as Record<string, Record<string, unknown>>)['RULE-ID-1'] as object),
          lastVerified: {
            date: '2026-04-22',
            source: 'EUR-Lex',
            by: 'staff-sub-secret',
            byName: 'Staff Secret',
          },
        },
      },
    });
    const json = JSON.stringify(
      toRabiesStatus(PET, evaluation(), withBy, 'fr', '2026-06-15T10:00:00.000Z'),
    );
    expect(json).not.toMatch(/staff-sub-secret|Staff Secret|publishedBy|byName/);
  });
});

describe('toRabiesSlot', () => {
  it('[FR-154] valid slot with the rules version and the stale flag', () => {
    const slot = toRabiesSlot(evaluation());
    expect(RabiesSlotSchema.safeParse(slot).success).toBe(true);
    expect(slot).toEqual({
      status: 'valid',
      validFrom: '2026-05-22',
      validUntil: '2027-05-01',
      daysLeft: 334,
      rulesVersion: '2026.1',
      stale: false,
    });
  });

  it('unknown with missing and no rules version', () => {
    expect(
      toRabiesSlot(
        evaluation({
          status: 'unknown',
          rules: null,
          missing: ['rules_unavailable'],
          daysLeft: undefined,
          validFrom: undefined,
          validUntil: undefined,
        }),
      ),
    ).toEqual({ status: 'unknown', missing: ['rules_unavailable'] });
    expect(unknownSlot()).toEqual({ status: 'unknown', missing: ['rules_unavailable'] });
    expect(RabiesSlotSchema.safeParse(unknownSlot()).success).toBe(true);
    expect(unknownSlot()).not.toBe(unknownSlot());
  });

  it('expired carries endedOn and failedRule when present', () => {
    expect(
      toRabiesSlot(
        evaluation({ status: 'invalid', failedRule: 'RULE-ID-1', endedOn: '2026-05-01' }),
      ),
    ).toMatchObject({
      status: 'invalid',
      failedRule: 'RULE-ID-1',
      endedOn: '2026-05-01',
    });
  });
});
