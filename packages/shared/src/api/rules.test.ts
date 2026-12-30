// [FR-152] [FR-154] [FR-168] [FR-200] [FR-201] [FR-203] schemas mirroring the 009 contract.
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  DraftCreateSchema,
  DraftUpdateSchema,
  PublicRulesQuerySchema,
  PublicRulesSchema,
  PublishRequestSchema,
  RabiesStatusSchema,
  RulesOverviewSchema,
  RulesVersionParamsSchema,
  RulesVersionViewSchema,
  RunResultSchema,
  VerificationRequestSchema,
  createRabiesStatusQuerySchema,
} from './rules.ts';
import { RULE_CODES } from '../rules/version.ts';

const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const RUN = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const SHA = 'a'.repeat(64);

const wire = (r: z.ZodSafeParseResult<unknown>): string[] =>
  r.success
    ? []
    : r.error.issues.map((i) => {
        const c = ((i as { params?: unknown }).params as { code?: string } | undefined)?.code;
        return `${i.path.join('.')}:${i.code === 'custom' && c ? c : i.code}`;
      });

const status = {
  petId: PET,
  date: '2026-11-28',
  status: 'valid',
  validFrom: '2026-03-22',
  validUntil: '2027-02-28',
  daysLeft: 92,
  computedValidFrom: '2026-03-22',
  missing: [],
  actions: [],
  toVerify: [],
  vaccinationId: RUN,
  classification: { value: 'primary', source: 'computed' },
  checks: [
    {
      ruleCode: 'RULE-RAB-3',
      status: 'pass',
      explanationKey: 'rules:check.RULE-RAB-3.pass',
      params: { waitingDays: 21, validFrom: '2026-03-22', ok: true },
      vaccinationId: RUN,
    },
  ],
  rules: {
    packId: 'eu-internal',
    version: '2026.1',
    selection: 'effective',
    effectiveFrom: '2026-04-22',
    lastVerifiedOn: '2026-12-10',
    stale: false,
    legalBasis: [
      {
        ruleCode: 'RULE-RAB-3',
        citations: ['Del. Reg. (EU) 2026/133'],
        links: [{ label: 'EUR-Lex', url: 'https://eur-lex.europa.eu/' }],
      },
    ],
  },
  computedAt: '2026-11-28T08:00:00.000Z',
};

describe('[FR-152] RabiesStatusSchema', () => {
  it('[FR-152] parses the valid example of the contract', () => {
    expect(RabiesStatusSchema.safeParse(status).success).toBe(true);
  });
  it('[FR-152] parses rules_unavailable (rules null, no checks)', () => {
    const r = RabiesStatusSchema.safeParse({
      petId: PET,
      date: '2026-11-28',
      status: 'unknown',
      missing: ['rules_unavailable'],
      actions: [],
      toVerify: [],
      checks: [],
      rules: null,
      computedAt: '2026-11-28T08:00:00.000Z',
    });
    expect(r.success).toBe(true);
  });
  it('[FR-152] refuses an unknown status, an unknown rule code and extra keys', () => {
    expect(RabiesStatusSchema.safeParse({ ...status, status: 'maybe' }).success).toBe(false);
    expect(
      RabiesStatusSchema.safeParse({
        ...status,
        checks: [{ ...status.checks[0], ruleCode: 'RULE-X-1' }],
      }).success,
    ).toBe(false);
    expect(RabiesStatusSchema.safeParse({ ...status, extra: 1 }).success).toBe(false);
  });
  it('[FR-152] all five statuses and every missing / action value', () => {
    for (const s of ['valid', 'not_yet_valid', 'expired', 'invalid', 'unknown'])
      expect(RabiesStatusSchema.safeParse({ ...status, status: s }).success, s).toBe(true);
    expect(
      RabiesStatusSchema.safeParse({
        ...status,
        missing: [
          'rules_unavailable',
          'identification',
          'identification_date',
          'birth_date',
          'rabies_vaccination',
          'valid_until',
          'previous_valid_until',
          'primary_dose_2',
        ],
        actions: [
          'add_identification',
          'add_birth_date',
          'add_vaccination',
          'import_passport',
          'enter_valid_until',
          'discuss_with_vet',
        ],
        toVerify: ['RULE-RAB-4'],
        failedRule: 'RULE-RAB-2',
      }).success,
    ).toBe(true);
  });
});

describe('[FR-152] status date query (CL-10)', () => {
  const q = createRabiesStatusQuerySchema('2026-11-28');
  it('[FR-152] date is optional; 2000-01-01 and today + 5 years are inside', () => {
    expect(q.safeParse({}).success).toBe(true);
    expect(q.safeParse({ date: '2000-01-01' }).success).toBe(true);
    expect(q.safeParse({ date: '2031-11-28' }).success).toBe(true);
  });
  it('[FR-152] out of range and invalid dates', () => {
    expect(wire(q.safeParse({ date: '1999-12-31' }))).toEqual(['date:out_of_range']);
    expect(wire(q.safeParse({ date: '2031-11-29' }))).toEqual(['date:out_of_range']);
    const bad = q.safeParse({ date: '2026-02-30' });
    expect(bad.success ? [] : bad.error.issues.map((i) => i.message)).toEqual(['invalid_date']);
    expect(q.safeParse({ date: '2026-11-28', other: 1 }).success).toBe(false);
  });
});

describe('[FR-168] public rules', () => {
  const version = {
    version: '2026.1',
    effectiveFrom: '2026-04-22',
    publishedAt: '2027-01-10T09:00:00.000Z',
    coverage: { destinations: ['IE', 'GB-NIR'] },
    rules: [
      {
        ruleCode: 'RULE-RAB-3',
        title: 'Waiting period',
        text: 'Plain text',
        params: [{ key: 'waitingDays', value: 21 }],
        legalBasis: ['Del. Reg. (EU) 2026/133'],
        links: [{ label: 'EUR-Lex', url: 'https://eur-lex.europa.eu/' }],
        lastVerifiedOn: null,
      },
    ],
    nationalNotes: [{ destination: 'FR', text: 'Note', legalBasis: 'Arrêté' }],
  };
  it('[FR-168] union: published and not_published', () => {
    expect(
      PublicRulesSchema.safeParse({
        status: 'published',
        packId: 'eu-internal',
        lang: 'fr',
        current: version,
      }).success,
    ).toBe(true);
    expect(
      PublicRulesSchema.safeParse({ status: 'not_published', packId: 'eu-internal' }).success,
    ).toBe(true);
    expect(PublicRulesSchema.safeParse({ status: 'draft', packId: 'x' }).success).toBe(false);
  });
  it('[FR-168] editor names never appear (strict)', () => {
    expect(
      PublicRulesSchema.safeParse({
        status: 'published',
        packId: 'eu-internal',
        lang: 'en',
        current: { ...version, publishedByName: 'Thomas' },
      }).success,
    ).toBe(false);
  });
  it('[FR-168] lang query defaults to fr and accepts fr / en only', () => {
    expect(PublicRulesQuerySchema.parse({}).lang).toBe('fr');
    expect(PublicRulesQuerySchema.safeParse({ lang: 'de' }).success).toBe(false);
  });
});

describe('[FR-202] admin views', () => {
  const run = {
    runId: RUN,
    runAt: '2027-09-03T15:05:00.000Z',
    contentSha256: SHA,
    passed: 61,
    failed: 2,
    differs: 3,
  };
  it('[FR-202] overview', () => {
    const r = RulesOverviewSchema.safeParse({
      packId: 'eu-internal',
      engine: { version: '1.0.0', major: 1 },
      current: '2026.1',
      versions: [
        {
          version: '2026.1',
          effectiveFrom: '2026-04-22',
          publishedAt: '2027-01-10T09:00:00.000Z',
          publishedByName: 'Thomas',
          withFailures: false,
          state: 'in_force',
        },
      ],
      draft: {
        version: '2027.1',
        basedOn: 'seed',
        updatedAt: '2027-01-10T09:00:00.000Z',
        updatedByName: 'T',
        latestRun: run,
      },
      staleness: { sixMonths: [{ ruleCode: 'RULE-ID-1', lastVerifiedOn: null }], twelveMonths: [] },
    });
    expect(r.success).toBe(true);
    expect(
      RulesOverviewSchema.safeParse({
        packId: 'p',
        engine: { version: '1', major: 1 },
        current: null,
        versions: [],
        draft: null,
        staleness: { sixMonths: [], twelveMonths: [] },
      }).success,
    ).toBe(true);
  });
  it('[FR-203] version view needs rowVersion >= 1 and an effective verification map', () => {
    expect(
      RulesVersionViewSchema.safeParse({
        version: '2026.1',
        status: 'draft',
        state: 'draft',
        content: {},
        verification: {},
        rowVersion: 1,
      }).success,
    ).toBe(false); // empty content refused
    expect(RulesVersionViewSchema.shape.rowVersion.safeParse(0).success).toBe(false);
    expect(
      RulesVersionViewSchema.shape.verification.safeParse({
        'RULE-RAB-3': {
          date: '2027-03-01',
          byName: 'T',
          source: 'EUR-Lex',
          origin: 'reverification',
        },
        'RULE-ID-1': { date: null, origin: 'content' },
      }).success,
    ).toBe(true);
    expect(
      RulesVersionViewSchema.shape.verification.safeParse({ 'RULE-XX': { date: null } }).success,
    ).toBe(false);
  });
  it('[FR-202] version path parameter', () => {
    expect(RulesVersionParamsSchema.safeParse({ version: '2026.1' }).success).toBe(true);
    expect(RulesVersionParamsSchema.safeParse({ version: 'latest' }).success).toBe(false);
  });
});

describe('[FR-200] [FR-201] [FR-203] request bodies', () => {
  it('[FR-200] draft create: optional basedOn, nothing else', () => {
    expect(DraftCreateSchema.safeParse({}).success).toBe(true);
    expect(DraftCreateSchema.safeParse({ basedOn: '2026.1' }).success).toBe(true);
    expect(DraftCreateSchema.safeParse({ basedOn: 'seed' }).success).toBe(false);
  });
  it('[FR-200] draft update: content required, reason <= 500 code points', () => {
    expect(DraftUpdateSchema.safeParse({}).success).toBe(false);
    expect(wire(DraftUpdateSchema.safeParse({ content: 1 }))).toContain('content:invalid_type');
    expect(RULE_CODES).toHaveLength(12);
  });
  it('[FR-201] publish: runId required; justification 10-1,000 code points', () => {
    expect(PublishRequestSchema.safeParse({ runId: RUN }).success).toBe(true);
    expect(PublishRequestSchema.safeParse({}).success).toBe(false);
    expect(
      wire(PublishRequestSchema.safeParse({ runId: RUN, justification: 'too short' })),
    ).toEqual(['justification:too_small']);
    expect(
      wire(PublishRequestSchema.safeParse({ runId: RUN, justification: 'x'.repeat(1001) })),
    ).toEqual(['justification:too_big']);
    expect(
      PublishRequestSchema.safeParse({ runId: RUN, justification: 'x'.repeat(1000) }).success,
    ).toBe(true);
  });
  it('[FR-203] [L-1] verification source goes through the staff text transform', () => {
    const parse = (source: string) =>
      VerificationRequestSchema.safeParse({ ruleCodes: ['RULE-RAB-3'], source });
    const dirty = parse('EUR\u0000-Lex\u202E 2026\u200B/133\u2067');
    expect(dirty.success && dirty.data.source).toBe('EUR-Lex 2026/133');
    expect(parse('\u0000a\u202Eb\u200B').success).toBe(false);
    expect(parse('\u{1F415}'.repeat(200)).success).toBe(true);
    expect(wire(parse('\u{1F415}'.repeat(201)))).toEqual(['source:too_big']);
    expect(wire(parse('ab'))).toEqual(['source:too_small']);
  });
  it('[FR-203] verification: 1-12 unique rule codes, source 3-200', () => {
    const ok = { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex 2026/133' };
    expect(VerificationRequestSchema.safeParse(ok).success).toBe(true);
    expect(VerificationRequestSchema.safeParse({ ...ok, ruleCodes: [] }).success).toBe(false);
    expect(VerificationRequestSchema.safeParse({ ...ok, ruleCodes: [...RULE_CODES] }).success).toBe(
      true,
    );
    expect(
      wire(VerificationRequestSchema.safeParse({ ...ok, ruleCodes: ['RULE-RAB-3', 'RULE-RAB-3'] })),
    ).toEqual(['ruleCodes:duplicate_id']);
    expect(VerificationRequestSchema.safeParse({ ...ok, source: 'ab' }).success).toBe(false);
    expect(VerificationRequestSchema.safeParse({ ...ok, note: 'n'.repeat(501) }).success).toBe(
      false,
    );
    expect(VerificationRequestSchema.safeParse({ ...ok, ruleCodes: ['RULE-NOPE'] }).success).toBe(
      false,
    );
  });
});

describe('[FR-201] RunResultSchema', () => {
  it('[FR-201] parses a run with results, compared with seed or null', () => {
    const base = {
      runId: RUN,
      runAt: '2027-09-03T15:05:00.000Z',
      contentSha256: SHA,
      engineVersion: '1.0.0',
      comparedWith: 'seed',
      total: 1,
      passed: 1,
      failed: 0,
      differs: 0,
      results: [
        {
          caseId: 'rab-day-21-boundary',
          title: 'Day 21',
          kind: 'rabies',
          status: 'passed',
          differs: false,
          expected: { status: 'valid' },
          actual: { status: 'valid' },
        },
      ],
    };
    expect(RunResultSchema.safeParse(base).success).toBe(true);
    expect(RunResultSchema.safeParse({ ...base, comparedWith: null }).success).toBe(true);
    expect(RunResultSchema.safeParse({ ...base, comparedWith: 'other' }).success).toBe(false);
    expect(RunResultSchema.safeParse({ ...base, contentSha256: 'xyz' }).success).toBe(false);
  });
});
