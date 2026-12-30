// Test fixtures of the back office rules screens (009).
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';

export function versionView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const rules: Record<string, unknown> = {};
  for (const code of RULE_CODES) {
    rules[code] = {
      params: code === 'RULE-RAB-3' ? { waitingDays: 21 } : {},
      title: { fr: `Titre ${code}`, en: `Title ${code}` },
      text: { fr: `Texte ${code}`, en: `Text ${code}` },
      legalBasis: [{ citation: { fr: 'Règlement', en: 'Regulation' }, celex: '32013R0576' }],
      links: [],
    };
  }
  return {
    version: '2026.1',
    status: 'published',
    state: 'in_force',
    basedOn: 'seed',
    content: {
      schemaVersion: 1,
      packId: 'eu-internal',
      engineMajor: 1,
      effectiveFrom: '2026-06-01',
      coverage: { origins: ['FR'], destinations: ['IE'], notCoveredLink: { label: {}, url: '' } },
      countryZones: { IE: 'Europe/Dublin' },
      rules,
      nationalNotes: [],
    },
    verification: {
      'RULE-RAB-3': {
        date: '2026-11-02',
        byName: 'Camille',
        source: 'EUR-Lex 2026/133',
        origin: 'content',
      },
    },
    publishedAt: '2026-06-01T08:00:00Z',
    publishedByName: 'Camille',
    withFailures: false,
    rowVersion: 3,
    ...overrides,
  };
}

const RULE_PARAMS: Record<string, Record<string, unknown>> = {
  'RULE-ID-1': { tattooCutoffDate: '2011-07-03', transponderTransitionDate: '2026-04-22' },
  'RULE-RAB-2': { minAgeDays: 84 },
  'RULE-RAB-3': { waitingDays: 21 },
  'RULE-TRV-1': { species: ['dog', 'cat', 'ferret'] },
  'RULE-PSP-1': { transitionDate: '2026-04-22', legacyAcceptedUntil: '2028-01-01' },
  'RULE-ECH-1': { territories: ['IE'], minHours: 24, maxHours: 120, species: ['dog'] },
  'RULE-NB-1': { maxAnimals: 5 },
};

/** A content document that passes `RulesVersionContentSchema` (every rule has its parameters and a verification). */
export function validContent(): Record<string, unknown> {
  const rules: Record<string, unknown> = {};
  for (const code of RULE_CODES) {
    rules[code] = {
      params: RULE_PARAMS[code] ?? {},
      title: { fr: `Titre ${code}`, en: `Title ${code}` },
      text: { fr: `Texte ${code}`, en: `Text ${code}` },
      legalBasis: [{ citation: { fr: 'Règlement', en: 'Regulation' }, celex: '32013R0576' }],
      links: [],
      lastVerified: { date: '2026-11-02', source: 'EUR-Lex 2026/133' },
    };
  }
  return {
    schemaVersion: 1,
    packId: 'eu-internal',
    engineMajor: 1,
    effectiveFrom: '2026-06-01',
    coverage: {
      origins: ['FR'],
      destinations: ['IE'],
      notCoveredLink: {
        label: { fr: 'Voyager avec un animal', en: 'Travelling with pets' },
        url: 'https://food.ec.europa.eu/animals/movement-pets_en',
      },
    },
    countryZones: { IE: 'Europe/Dublin' },
    rules,
    nationalNotes: [],
  };
}

const SHA = 'a'.repeat(64);
export const RUN_ID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

export function runSummary(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: RUN_ID,
    runAt: '2026-12-29T09:00:00Z',
    contentSha256: SHA,
    passed: 48,
    failed: 0,
    differs: 0,
    ...overrides,
  };
}

/** A draft version view (editable) holding `validContent()`. */
export function draftView(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: '2026.2',
    status: 'draft',
    state: 'draft',
    basedOn: '2026.1',
    content: validContent(),
    contentSha256: SHA,
    verification: {},
    rowVersion: 2,
    ...overrides,
  };
}

export function runResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: RUN_ID,
    runAt: '2026-12-29T09:00:00Z',
    contentSha256: SHA,
    engineVersion: '1.0.0',
    comparedWith: '2026.1',
    total: 3,
    passed: 3,
    failed: 0,
    differs: 0,
    results: [
      {
        caseId: 'rab-valid-1',
        title: 'Valid booster',
        kind: 'rabies',
        status: 'passed',
        differs: false,
      },
      {
        caseId: 'rab-wait-21',
        title: 'Waiting 21 days',
        kind: 'rabies',
        status: 'passed',
        differs: false,
      },
      {
        caseId: 'trv-ie-1',
        title: 'Travel to Ireland',
        kind: 'travel',
        status: 'passed',
        differs: false,
      },
    ],
    ...overrides,
  };
}
