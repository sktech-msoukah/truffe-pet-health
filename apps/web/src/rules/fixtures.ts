// Synthetic rabies status payloads of the web tests (no real pet data).
import type { RabiesStatus } from '@truffe-pet-health/shared/api/rules';

export const PET = '01HZZZZZZZZZZZZZZZZZZZZZZA';
export const VAX = '01HZZZZZZZZZZZZZZZZZZZZZZV';

export const RULES_USED: NonNullable<RabiesStatus['rules']> = {
  packId: 'eu-internal',
  version: '2026.1',
  selection: 'effective',
  effectiveFrom: '2026-01-01',
  lastVerifiedOn: '2026-10-15',
  stale: false,
  legalBasis: [
    {
      ruleCode: 'RULE-RAB-3',
      citations: ['Regulation (EU) 576/2013'],
      links: [{ label: 'EUR-Lex', url: 'https://eur-lex.europa.eu/eli/reg/2013/576/oj' }],
    },
  ],
};

export function status(partial: Partial<RabiesStatus> = {}): RabiesStatus {
  return {
    petId: PET,
    date: '2026-11-28',
    status: 'valid',
    validFrom: '2026-03-22',
    validUntil: '2027-02-28',
    daysLeft: 92,
    missing: [],
    actions: [],
    toVerify: [],
    checks: [
      {
        ruleCode: 'RULE-ID-1',
        status: 'pass',
        explanationKey: 'check.RULE-ID-1.pass_microchip',
        params: { identificationDate: '2025-12-01' },
      },
      {
        ruleCode: 'RULE-RAB-3',
        status: 'pass',
        explanationKey: 'check.RULE-RAB-3.pass',
        params: { waitingDays: 21, validFrom: '2026-03-22', vaccinationDate: '2026-03-01' },
        vaccinationId: VAX,
        counts: true,
      },
    ],
    rules: RULES_USED,
    computedAt: '2026-11-28T09:00:00Z',
    ...partial,
  };
}
