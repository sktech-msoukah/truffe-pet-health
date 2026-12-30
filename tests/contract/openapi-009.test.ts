// Contract test OpenAPI <-> Zod <-> router for slice 009 [NFR-010] [NFR-032] [US-051] [US-055] [US-068] [US-069] [FR-152]
// [FR-154] [FR-168] [FR-170] [FR-200] [FR-201] [FR-202] [FR-203] [FR-205].
// Parses specs/009-rabies-rules-engine/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (api/rules.ts, rules/version.ts), compared GENERICALLY (property
//     names, required keys, strictness, nullability, enums, bounds, union branches), never against a hard-coded list;
//   - the additive changes to 005, 002 and 004 (RabiesSlot on the dashboard and the health status, `provisional`,
//     `AdminMe.capabilities.rulesCatalog`, the `rules_stale` notification) and the unchanged error code list;
//   - the 10 operations against the Lambda routers (`api-records`, `api-rules`), the CDK route tables and the
//     synthesized template (the public route has no authorizer), the rate-limit scopes and the roles of `x-staff-roles`
//     against the route options and the staff guard;
//   - every refine code and reason written in the contract (each is emitted by the code);
//   - the cross-account registry (the rabies route and the 8 administration routes).
// Disagreements between the contract and the code are NOT allow-listed here; a real one is marked `it.fails` with a
// comment that names both sides. The as-built deviations of the contract are pinned in their own describe block.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AdminMeSchema, ERROR_CODES, ErrorCodeSchema } from '@truffe-pet-health/shared';
import { RULES_ERROR_REASONS, RULES_ISSUE_CODES } from '@truffe-pet-health/shared/api/errors';
import { NOTIFICATION_TYPES } from '@truffe-pet-health/shared/api/notifications';
import { RabiesSlotSchema } from '@truffe-pet-health/shared/api/records';
import {
  DraftCreateSchema,
  DraftUpdateSchema,
  PUBLIC_RULES_LANGS,
  PublicRuleSchema,
  PublicRulesNotPublishedSchema,
  PublicRulesPublishedSchema,
  PublicRulesQuerySchema,
  PublicRulesSchema,
  PublicRulesVersionSchema,
  PublishRequestSchema,
  RABIES_ACTION_VALUES,
  RABIES_CLASSIFICATION_VIEW_VALUES,
  RABIES_MISSING_VALUES,
  RABIES_STATUS_VALUES,
  RULE_CHECK_STATUSES,
  RULE_VERSION_STATES,
  RabiesStatusQuerySchema,
  RabiesStatusSchema,
  RuleCheckSchema,
  RulesOverviewSchema,
  RulesUsedSchema,
  RulesVersionParamsSchema,
  RulesVersionViewSchema,
  RunResultSchema,
  RunSummarySchema,
  VerificationRequestSchema,
  VersionSummarySchema,
  createRabiesStatusQuerySchema,
} from '@truffe-pet-health/shared/api/rules';
import {
  RULES_LIMITS,
  RULES_PARAM_BOUNDS,
  RULES_RATE_LIMITS,
  RULES_RATE_SCOPES,
  RULES_PUBLIC_MAX_AGE_SEC,
  RULES_VERSION_ID_PATTERN,
} from '@truffe-pet-health/shared/rules/limits';
import {
  CountryOrTerritorySchema,
  LastVerifiedSchema,
  LinkSchema,
  LocalisedSchema,
  NationalNoteSchema,
  RULE_CODES,
  RuleCodeSchema,
  RulesVersionContentSchema,
  RulesVersionIdSchema,
} from '@truffe-pet-health/shared/rules/version';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { PUBLIC_RULES_ROUTE_KEY, RULES_ROUTES } from '../../infra/lib/constructs/rules.ts';
import { RECORDS_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { synth } from '../../infra/test/helpers/synth.ts';
import { routes as recordRoutes } from '../../services/api/src/records/handler.ts';
import { routes as rulesRoutes } from '../../services/api/src/rules/handler.ts';
import { RULES_STAFF_ROLES } from '../../services/api/src/rules/common.ts';
import { PUBLIC_CACHE_CONTROL } from '../../services/api/src/rules/routes/public.ts';
import { NotFoundError } from '../../services/api/src/platform/errors.ts';
import { PUBLIC_CACHE_CONTROL_PATTERN } from '../../services/api/src/platform/http.ts';
import {
  clearStaffCache,
  staffGuard,
  type LiveStaff,
} from '../../services/api/src/platform/middleware/staff-guard.ts';
import {
  assertRegistryValid,
  crossAccountRegistry,
  selfOnlyRoutes,
  staffRoutes009,
  type OwnerIds,
} from '../acceptance/cross-account/registry.ts';
import {
  asObj,
  compare,
  makeContractResolver,
  norm,
  zodJson,
  type Json,
} from './support/openapi-compare.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
const load = (slice: string): Json =>
  parse(readFileSync(resolve(repoRoot, `specs/${slice}/contracts/openapi.yaml`), 'utf8')) as Json;

const openapi = load('009-rabies-rules-engine');
const openapi008 = load('008-ai-governance-feedback');
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const schemas008 = asObj(asObj(openapi008.components, 'components008').schemas, 'schemas008');
const paths = asObj(openapi.paths, 'paths');
const info = String(asObj(openapi.info, 'info').description);
const contractResolver = makeContractResolver(schemas);

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

function diffsOf(
  contractName: string,
  zod: z.ZodType,
  opts: { inputOnly?: boolean; contract?: Json } = {},
): string[] {
  const z1 = zodJson(zod, opts.inputOnly ?? false);
  const diffs: string[] = [];
  compare(
    contractName,
    norm((opts.contract ?? schemas)[contractName], contractResolver),
    norm(z1.node, z1.res),
    diffs,
    true,
  );
  return diffs;
}

interface WireIssue {
  path: string;
  code: string;
  params?: Record<string, unknown>;
}
/** Issues as the platform puts them on the wire: the refine `params.code` (else the Zod code) and the other params. */
const wireIssues = (schema: z.ZodType, input: unknown): WireIssue[] => {
  const r = schema.safeParse(input);
  if (r.success) return [];
  return r.error.issues.map((i) => {
    const p = (i as unknown as { params?: Record<string, unknown> }).params;
    const { code, ...rest } = p ?? {};
    return {
      path: i.path.join('.'),
      code: typeof code === 'string' ? code : i.code,
      ...(Object.keys(rest).length > 0 && { params: rest }),
    };
  });
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'node_modules' ? [] : sourceFiles(p);
    return f.endsWith('.ts') && !f.includes('.test') && !f.includes('test-helpers') ? [p] : [];
  });
const productionSource = [
  ...sourceFiles(join(repoRoot, 'services/api/src')),
  ...sourceFiles(join(repoRoot, 'packages/shared/src')),
]
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const readSource = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8');

const ID = '0'.repeat(26);
const NOW = '2026-12-01T10:00:00.000Z';
const SUB = '11111111-2222-4333-8444-555555555555';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const contractOps = Object.entries(paths)
  .flatMap(([p, item]) =>
    Object.keys(asObj(item, p))
      .filter((m) => METHODS.includes(m))
      .map((m) => `${m.toUpperCase()} /v1${p}`),
  )
  .sort();
const operation = (key: string): Json => {
  const [m, p] = key.split(' ') as [string, string];
  return asObj(asObj(paths[p.replace(/^\/v1/, '')], p)[m.toLowerCase()], key);
};
const statuses = (key: string): string[] => Object.keys(asObj(operation(key).responses, key));
const paramRefs = (key: string): string[] =>
  ((operation(key).parameters as Json[] | undefined) ?? []).map((p) => String(p.$ref ?? p.name));
const staffRolesOf = (key: string): string[] | undefined =>
  operation(key)['x-staff-roles'] as string[] | undefined;
const example = (key: string, status: string, name: string): unknown => {
  const response = asObj(asObj(operation(key).responses, key)[status], status);
  const content = asObj(asObj(response.content, 'content')['application/json'], 'json');
  return asObj(asObj(content.examples, 'examples')[name], name).value;
};
const requestExample = (key: string, name: string): unknown => {
  const body = asObj(operation(key).requestBody, 'body');
  const content = asObj(asObj(body.content, 'content')['application/json'], 'json');
  return asObj(asObj(content.examples, 'examples')[name], name).value;
};

const RABIES_OP = 'GET /v1/pets/{petId}/rabies-status';
const PUBLIC_OP = 'GET /v1/public/rules';
const ADMIN_OPS = contractOps.filter((k) => k.split(' ')[1]!.startsWith('/v1/admin/'));

// ---------------------------------------------------------------------------------------------------------------
// Inventory of the component schemas
// ---------------------------------------------------------------------------------------------------------------

/** Object and union component schemas -> Zod mirror (compared generically, nested levels included). */
const MIRRORS: Record<string, { zod: z.ZodType; inputOnly?: boolean }> = {
  // Texts and rules content: `.transform` (sanitising, rule map), so the request side is the input side.
  Localised: { zod: LocalisedSchema, inputOnly: true },
  Link: { zod: LinkSchema, inputOnly: true },
  LastVerified: { zod: LastVerifiedSchema },
  NationalNote: { zod: NationalNoteSchema, inputOnly: true },
  RulesVersionContent: { zod: RulesVersionContentSchema, inputOnly: true },
  RuleCheck: { zod: RuleCheckSchema },
  RulesUsed: { zod: RulesUsedSchema },
  RabiesStatus: { zod: RabiesStatusSchema },
  RabiesSlot: { zod: RabiesSlotSchema },
  PublicRule: { zod: PublicRuleSchema },
  PublicRulesVersion: { zod: PublicRulesVersionSchema },
  PublicRules: { zod: PublicRulesPublishedSchema },
  PublicRulesNotPublished: { zod: PublicRulesNotPublishedSchema },
  VersionSummary: { zod: VersionSummarySchema },
  RunSummary: { zod: RunSummarySchema },
  RulesOverview: { zod: RulesOverviewSchema },
  RulesVersionView: { zod: RulesVersionViewSchema, inputOnly: true },
  DraftCreate: { zod: DraftCreateSchema },
  DraftUpdate: { zod: DraftUpdateSchema, inputOnly: true },
  RunResult: { zod: RunResultSchema },
  PublishRequest: { zod: PublishRequestSchema, inputOnly: true },
  VerificationRequest: { zod: VerificationRequestSchema, inputOnly: true },
};
/** Scalars, enums and the open maps: checked below by samples (patterns, limits, enum values). */
const SCALARS = [
  'Id26',
  'LocalDate',
  'Instant',
  'RulesVersionId',
  'RuleCode',
  'CountryOrTerritory',
  'RuleParams',
  'RuleContent',
  'RabiesStatusValue',
  'RabiesMissing',
  'RabiesAction',
];
const MODEL_SCHEMAS = ['ErrorCode', 'ValidationIssue', 'ApiError', 'GatewayError'];

/** `boundedInt` is a number refine in Zod (JSON Schema `number`), the contract says `integer`: checked by sample. */
const INTEGER_BLIND = (d: string): boolean => d.endsWith(': type contract=integer zod=number');
/**
 * `LocalisedSchema` declares `fr` and `en` optional and requires both in its transform (the issue is
 * `missing_translation` on the missing language, not Zod's `required`): the JSON Schema of the input says "none required"
 * where the contract says [en, fr]. Proved by behaviour in the limits test below.
 */
const LOCALISED_BLIND = (d: string): boolean => d.endsWith(': required contract=[en,fr] zod=[]');

describe('openapi 009 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar or the error model', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(MIRRORS), ...SCALARS, ...MODEL_SCHEMAS].sort(),
    );
  });

  it('[NFR-032] the comparator detects drift (property, required, strictness, enum, type)', () => {
    expect(diffsOf('RunSummary', RunSummarySchema)).toEqual([]);
    const original = schemas.RunSummary;
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = JSON.parse(JSON.stringify(original)) as Json;
      mutate(c);
      schemas.RunSummary = c;
      try {
        expect(diffsOf('RunSummary', RunSummarySchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.RunSummary = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').extra = { type: 'string' };
    }, /only in contract=\[extra\]/);
    check((c) => {
      c.required = ['runId', 'runAt'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    check((c) => {
      asObj(c.properties, 'p').passed = { type: 'string' };
    }, /type contract=string zod=integer/);
  });

  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      const m = MIRRORS[name]!;
      expect(
        diffsOf(name, m.zod, { inputOnly: m.inputOnly ?? false }).filter(
          (d) => !INTEGER_BLIND(d) && !LOCALISED_BLIND(d),
        ),
      ).toEqual([]);
    },
  );

  it('[NFR-032] the oneOf of the public route is the two Zod answers (`PublicRulesSchema` is their discriminated union)', () => {
    const ok = asObj(asObj(asObj(operation(PUBLIC_OP).responses, 'r')['200'], '200').content, 'c');
    const branches = (asObj(asObj(ok['application/json'], 'j').schema, 's').oneOf as Json[]).map(
      (b) => String(b.$ref).replace(/^.*\//, ''),
    );
    expect(branches).toEqual(['PublicRules', 'PublicRulesNotPublished']);
    const published = PublicRulesSchema.safeParse(
      example(RABIES_OP, '200', 'valid') && {
        status: 'published',
        packId: 'eu-internal',
        lang: 'fr',
        current: {
          version: '2026.1',
          effectiveFrom: '2026-04-22',
          publishedAt: NOW,
          coverage: { destinations: ['FR', 'GB-NIR'] },
          rules: [],
          nationalNotes: [],
        },
      },
    );
    expect(published.success).toBe(true);
    expect(
      PublicRulesSchema.safeParse({ status: 'not_published', packId: 'eu-internal' }).success,
    ).toBe(true);
    expect(PublicRulesSchema.safeParse({ status: 'draft', packId: 'eu-internal' }).success).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Scalars, enums and patterns
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 009 scalars, enums and patterns [NFR-032]', () => {
  it('[NFR-032] enums of the contract are the shared lists, in order', () => {
    expect(asObj(schemas.RuleCode, 'rc').enum).toEqual([...RULE_CODES]);
    expect(asObj(schemas.RabiesStatusValue, 'v').enum).toEqual([...RABIES_STATUS_VALUES]);
    expect(asObj(schemas.RabiesMissing, 'v').enum).toEqual([...RABIES_MISSING_VALUES]);
    expect(asObj(schemas.RabiesAction, 'v').enum).toEqual([...RABIES_ACTION_VALUES]);
    const prop = (schema: string, name: string): Json =>
      asObj(asObj(asObj(schemas[schema], schema).properties, 'p')[name], name);
    expect(prop('RuleCheck', 'status').enum).toEqual([...RULE_CHECK_STATUSES]);
    expect(prop('VersionSummary', 'state').enum).toEqual([...RULE_VERSION_STATES]);
    expect(
      asObj(asObj(asObj(schemas.RabiesStatus, 'rs').properties, 'p').classification, 'c'),
    ).toBeDefined();
    const cls = asObj(
      asObj(asObj(asObj(schemas.RabiesStatus, 'rs').properties, 'p').classification, 'c')
        .properties,
      'cp',
    );
    expect(asObj(cls.value, 'v').enum).toEqual([...RABIES_CLASSIFICATION_VIEW_VALUES]);
    expect(asObj(cls.source, 's').enum).toEqual(['user', 'computed']);
    expect(prop('RulesUsed', 'selection').enum).toEqual(['effective', 'current_fallback']);
    expect(prop('PublicRules', 'lang').enum).toEqual([...PUBLIC_RULES_LANGS]);
    expect(prop('RunResult', 'comparedWith')).toBeDefined();
  });

  it('[NFR-032] RulesVersionId, Id26, LocalDate and the rule code patterns hold in Zod', () => {
    const pattern = new RegExp(String(asObj(schemas.RulesVersionId, 'v').pattern));
    expect(String(pattern)).toBe(String(RULES_VERSION_ID_PATTERN));
    for (const [v, ok] of [
      ['2026.1', true],
      ['2026.1234', true],
      ['2026.12345', false],
      ['26.1', false],
      ['2026-1', false],
      ['2026.', false],
    ] as const) {
      expect(pattern.test(v), v).toBe(ok);
      expect(RulesVersionIdSchema.safeParse(v).success, v).toBe(ok);
      expect(RulesVersionParamsSchema.safeParse({ version: v }).success, v).toBe(ok);
    }
    const id = new RegExp(String(asObj(schemas.Id26, 'id').pattern));
    expect(id.test(ID)).toBe(true);
    expect(id.test('U'.repeat(26))).toBe(false);
    const date = new RegExp(String(asObj(schemas.LocalDate, 'ld').pattern));
    expect(date.test('2026-12-01')).toBe(true);
    expect(date.test('01/12/2026')).toBe(false);
    expect(RabiesStatusQuerySchema.safeParse({ date: '01/12/2026' }).success).toBe(false);
    expect(RuleCodeSchema.safeParse('RULE-XXX-9').success).toBe(false);
  });

  it('[NFR-032] CountryOrTerritory: the contract pattern is the wire shape and Zod also checks the code list (`unknown_country`)', () => {
    const pattern = new RegExp(String(asObj(schemas.CountryOrTerritory, 'c').pattern));
    for (const [v, ok] of [
      ['FR', true],
      ['GB-NIR', true],
      ['fr', false],
      ['FRA', false],
      ['GB-SCT', false],
    ] as const) {
      expect(pattern.test(v), v).toBe(ok);
    }
    expect(CountryOrTerritorySchema.safeParse('FR').success).toBe(true);
    expect(CountryOrTerritorySchema.safeParse('GB-NIR').success).toBe(true);
    expect(wireIssues(CountryOrTerritorySchema, 'ZZ')[0]).toMatchObject({
      code: 'unknown_country',
    });
  });

  it('[NFR-032] the contract ETag pattern is the platform `"v<n>"` header and the header parameters match the platform patterns', () => {
    const etag = new RegExp(
      String(asObj(asObj(asObj(components.headers, 'h').ETag, 'e').schema, 's').pattern),
    );
    expect(etag.test('"v1"')).toBe(true);
    expect(etag.test('v1')).toBe(false);
    const header = (name: string): Json =>
      asObj(asObj(components.parameters, 'params')[name], name).schema as Json;
    const idem = header('IdempotencyKey');
    expect(new RegExp(String(idem.pattern)).test('cross-account-key-0021')).toBe(true);
    expect(idem).toMatchObject({ minLength: 16, maxLength: 64 });
    expect(new RegExp(String(header('IfMatch').pattern)).test('"v3"')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Samples valid for the contract parse with Zod
// ---------------------------------------------------------------------------------------------------------------

const seed = JSON.parse(
  readFileSync(resolve(repoRoot, 'packages/rules-engine/seed/eu-internal-2026.1.json'), 'utf8'),
) as unknown;
const runSummary = {
  runId: ID,
  runAt: NOW,
  contentSha256: 'a'.repeat(64),
  passed: 40,
  failed: 2,
  differs: 3,
};

describe('openapi 009 samples valid for the contract parse with Zod [NFR-032] [FR-152] [FR-168]', () => {
  it('[FR-152] [FR-154] the contract rabies status examples parse (valid, rules not published)', () => {
    expect(RabiesStatusSchema.parse(example(RABIES_OP, '200', 'valid'))).toMatchObject({
      status: 'valid',
      daysLeft: 92,
      rules: { version: '2026.1', stale: false },
    });
    expect(RabiesStatusSchema.parse(example(RABIES_OP, '200', 'rulesNotPublished'))).toMatchObject({
      status: 'unknown',
      missing: ['rules_unavailable'],
      rules: null,
    });
    // the 005 payload (`{ status: 'unknown' }`) still parses as a slot, so 005 clients keep working
    expect(RabiesSlotSchema.safeParse({ status: 'unknown' }).success).toBe(true);
    expect(
      RabiesSlotSchema.safeParse({
        status: 'expired',
        endedOn: '2026-10-01',
        rulesVersion: '2026.1',
        stale: true,
        missing: ['valid_until'],
      }).success,
    ).toBe(true);
    expect(RabiesSlotSchema.safeParse({ status: 'maybe' }).success).toBe(false);
  });

  it('[FR-203] the contract verification request example parses', () => {
    const body = requestExample('POST /v1/admin/rules/versions/{version}/verifications', 'one');
    expect(VerificationRequestSchema.safeParse(body).success).toBe(true);
  });

  it('[FR-200] [FR-201] [FR-203] view, overview, run and public samples parse', () => {
    expect(RunSummarySchema.safeParse(runSummary).success).toBe(true);
    expect(
      RulesOverviewSchema.safeParse({
        packId: 'eu-internal',
        engine: { version: '1.0.0', major: 1 },
        current: '2026.1',
        versions: [
          {
            version: '2026.1',
            effectiveFrom: '2026-04-22',
            publishedAt: NOW,
            publishedByName: 'Rules Editor',
            withFailures: false,
            state: 'in_force',
          },
        ],
        draft: {
          version: '2026.2',
          basedOn: '2026.1',
          updatedAt: NOW,
          updatedByName: 'Rules Editor',
          latestRun: runSummary,
        },
        staleness: {
          sixMonths: [{ ruleCode: 'RULE-RAB-3', lastVerifiedOn: '2026-04-01' }],
          twelveMonths: [{ ruleCode: 'RULE-NB-1', lastVerifiedOn: null }],
        },
      }).success,
    ).toBe(true);
    // nothing published: no current, no version, a draft based on the seed
    expect(
      RulesOverviewSchema.safeParse({
        packId: 'eu-internal',
        engine: { version: '1.0.0', major: 1 },
        current: null,
        versions: [],
        draft: { version: '2026.1', basedOn: 'seed', updatedAt: NOW, updatedByName: 'A' },
        staleness: { sixMonths: [], twelveMonths: [] },
      }).success,
    ).toBe(true);
    expect(
      RunResultSchema.safeParse({
        runId: ID,
        runAt: NOW,
        contentSha256: 'b'.repeat(64),
        engineVersion: '1.0.0',
        comparedWith: null,
        total: 1,
        passed: 0,
        failed: 1,
        differs: 1,
        results: [
          {
            caseId: 'rab.malta-1',
            title: 'Malta',
            kind: 'rabies',
            status: 'failed',
            differs: true,
            expected: { status: 'valid' },
            actual: { status: 'invalid' },
          },
        ],
      }).success,
    ).toBe(true);
    expect(PublicRulesQuerySchema.parse({}).lang).toBe('fr');
    expect(PublicRulesQuerySchema.safeParse({ lang: 'de' }).success).toBe(false);
    expect(PublicRulesQuerySchema.safeParse({ lang: 'en', extra: '1' }).success).toBe(false);
  });

  it('[FR-200] the bundled seed is a valid draft body (the cross-account PUT body is valid, so a 404 never hides a 400)', () => {
    expect(RulesVersionContentSchema.safeParse(seed).success).toBe(true);
    const put = staffRoutes009.find((e) => e.routeKey === 'PUT /v1/admin/rules/drafts/{version}')!;
    expect(
      DraftUpdateSchema.safeParse(put.buildRequest({ ownerId: SUB, resourceIds: {} }).body).success,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Bounds, refine codes and limits written in the contract
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 009 bounds, refine codes and limits [FR-152] [FR-200] [FR-201] [FR-203]', () => {
  const L = RULES_LIMITS;

  it('[FR-152] the `date` query: from 2000-01-01 to today + 5 years, else `out_of_range` with min and max', () => {
    const dateParam = (operation(RABIES_OP).parameters as Json[]).find((p) => p.name === 'date')!;
    expect(String(dateParam.description)).toContain('From 2000-01-01 to today + 5 years');
    expect(String(dateParam.description)).toContain('400 `out_of_range`');
    const q = createRabiesStatusQuerySchema('2026-12-01');
    expect(q.safeParse({}).success).toBe(true);
    expect(q.safeParse({ date: '2000-01-01' }).success).toBe(true);
    expect(q.safeParse({ date: '2031-12-01' }).success).toBe(true);
    for (const date of ['1999-12-31', '2031-12-02']) {
      expect(wireIssues(q, { date })[0], date).toMatchObject({
        path: 'date',
        code: 'out_of_range',
        params: { min: '2000-01-01', max: '2031-12-01' },
      });
    }
    expect(L.statusDateMin).toBe('2000-01-01');
    expect(L.statusDateMaxYears).toBe(5);
    expect(q.safeParse({ date: '2026-12-01', extra: 1 }).success).toBe(false);
  });

  it('[FR-201] publication: justification 10 to 1,000 code points after sanitising, a run id is required', () => {
    const props = asObj(asObj(schemas.PublishRequest, 'p').properties, 'pp');
    const j = asObj(props.justification, 'j');
    expect([j.minLength, j.maxLength]).toEqual([L.justificationMin, L.justificationMax]);
    expect(PublishRequestSchema.safeParse({ runId: ID }).success).toBe(true);
    expect(
      PublishRequestSchema.safeParse({ runId: ID, justification: 'a'.repeat(10) }).success,
    ).toBe(true);
    expect(
      PublishRequestSchema.safeParse({ runId: ID, justification: 'a'.repeat(1000) }).success,
    ).toBe(true);
    expect(
      wireIssues(PublishRequestSchema, { runId: ID, justification: 'a'.repeat(9) })[0],
    ).toMatchObject({
      path: 'justification',
      code: 'too_small',
    });
    expect(
      wireIssues(PublishRequestSchema, { runId: ID, justification: 'a'.repeat(1001) })[0],
    ).toMatchObject({ code: 'too_big' });
    expect(PublishRequestSchema.safeParse({ justification: 'a'.repeat(10) }).success).toBe(false);
  });

  it('[FR-203] verification: 1 to 12 unique rule codes, a source of 3 to 200 characters, a note up to 500', () => {
    const props = asObj(asObj(schemas.VerificationRequest, 'v').properties, 'vp');
    expect(props.ruleCodes).toMatchObject({
      minItems: 1,
      maxItems: L.verificationRulesMax,
      uniqueItems: true,
    });
    expect(props.source).toMatchObject({ minLength: L.sourceMin, maxLength: L.sourceMax });
    expect(props.note).toMatchObject({ maxLength: L.noteMax });
    const ok = { ruleCodes: ['RULE-RAB-3'], source: 'EUR-Lex' };
    expect(VerificationRequestSchema.safeParse(ok).success).toBe(true);
    expect(VerificationRequestSchema.safeParse({ ...ok, ruleCodes: [...RULE_CODES] }).success).toBe(
      true,
    );
    expect(VerificationRequestSchema.safeParse({ ...ok, ruleCodes: [] }).success).toBe(false);
    expect(VerificationRequestSchema.safeParse({ ...ok, source: 'ab' }).success).toBe(false);
    expect(VerificationRequestSchema.safeParse({ ...ok, source: 'a'.repeat(201) }).success).toBe(
      false,
    );
    expect(VerificationRequestSchema.safeParse({ ...ok, note: 'a'.repeat(501) }).success).toBe(
      false,
    );
    expect(
      VerificationRequestSchema.safeParse({ ...ok, ruleCodes: ['RULE-RAB-3', 'RULE-RAB-3'] })
        .success,
    ).toBe(false);
  });

  it('[FR-200] draft update: reason up to 500 characters, content required', () => {
    const props = asObj(asObj(schemas.DraftUpdate, 'd').properties, 'dp');
    expect(props.reason).toMatchObject({ maxLength: L.reasonMax });
    expect(DraftUpdateSchema.safeParse({ content: seed, reason: 'a'.repeat(500) }).success).toBe(
      true,
    );
    expect(DraftUpdateSchema.safeParse({ content: seed, reason: 'a'.repeat(501) }).success).toBe(
      false,
    );
    expect(DraftUpdateSchema.safeParse({ reason: 'x' }).success).toBe(false);
  });

  it('[FR-200] content limits written in the contract: texts, links, legal basis, notes, source, https links, celex and note ids', () => {
    const localised = asObj(asObj(schemas.Localised, 'l').properties, 'lp');
    for (const lang of ['fr', 'en']) {
      expect(localised[lang]).toMatchObject({ minLength: L.textMin, maxLength: L.textMax });
    }
    const rule = asObj(asObj(schemas.RuleContent, 'r').properties, 'rp');
    expect(asObj(rule.legalBasis, 'lb')).toMatchObject({ minItems: 1, maxItems: L.legalBasisMax });
    expect(asObj(rule.links, 'ln')).toMatchObject({ maxItems: L.linksMax });
    const celex = asObj(
      asObj(asObj(asObj(rule.legalBasis, 'lb').items, 'i').properties, 'ip').celex,
      'c',
    );
    expect(String(new RegExp(String(celex.pattern)))).toBe(String(L.celexPattern));
    const link = asObj(asObj(schemas.Link, 'l').properties, 'lp');
    expect(asObj(link.url, 'u')).toMatchObject({ pattern: '^https://', maxLength: L.linkUrlMax });
    const lv = asObj(asObj(schemas.LastVerified, 'l').properties, 'lp');
    expect(lv.source).toMatchObject({ minLength: L.sourceMin, maxLength: L.sourceMax });
    const noteProps = asObj(asObj(schemas.NationalNote, 'n').properties, 'np');
    expect(String(new RegExp(String(asObj(noteProps.noteId, 'n').pattern)))).toBe(
      String(L.notePattern),
    );
    expect(
      asObj(asObj(asObj(schemas.RulesVersionContent, 'c').properties, 'cp').nationalNotes, 'nn'),
    ).toMatchObject({ maxItems: L.nationalNotesMax });
    expect(
      asObj(asObj(asObj(schemas.RulesVersionContent, 'c').properties, 'cp').effectiveFrom, 'ef'),
    ).toBeDefined();
    // behaviour in Zod
    expect(
      wireIssues(LinkSchema, { label: { fr: 'a', en: 'b' }, url: 'http://x.example/' })[0],
    ).toMatchObject({
      code: 'invalid_link',
    });
    expect(
      wireIssues(LinkSchema, {
        label: { fr: 'a', en: 'b' },
        url: `https://x.example/${'a'.repeat(500)}`,
      })[0],
    ).toMatchObject({ code: 'invalid_link' });
    expect(
      LinkSchema.safeParse({ label: { fr: 'a', en: 'b' }, url: 'https://eur-lex.europa.eu/' })
        .success,
    ).toBe(true);
    expect(wireIssues(LocalisedSchema, { fr: 'a' })[0]).toMatchObject({
      path: 'en',
      code: 'missing_translation',
    });
    expect(wireIssues(LocalisedSchema, { fr: 'a', en: '<b>x</b>' })[0]).toMatchObject({
      path: 'en',
      code: 'invalid_characters',
    });
    expect(wireIssues(LocalisedSchema, { fr: 'a', en: 'a'.repeat(2001) })[0]).toMatchObject({
      code: 'too_big',
    });
    expect(LocalisedSchema.safeParse({ fr: 'a', en: 'a'.repeat(2000) }).success).toBe(true);
    expect(wireIssues(LastVerifiedSchema, { date: '2026-12-01', source: 'ab' })[0]?.path).toBe(
      'source',
    );
    expect(
      wireIssues(NationalNoteSchema, {
        noteId: 'X',
        destination: 'FR',
        text: { fr: 'a', en: 'b' },
        legalBasis: { fr: 'a', en: 'b' },
      })[0]?.path,
    ).toBe('noteId');
  });

  it('[FR-200] parameter bounds written in the `RuleParams` description are the shared bounds and out of range values are `out_of_bounds`', () => {
    const description = String(asObj(schemas.RuleParams, 'rp').description);
    const B = RULES_PARAM_BOUNDS;
    expect(description).toContain(`minAgeDays\` (${B.minAgeDays.min}-${B.minAgeDays.max})`);
    expect(description).toContain(`waitingDays\` (${B.waitingDays.min}-${B.waitingDays.max})`);
    expect(description).toContain(`minHours\` (${B.hours.min}-${B.hours.max})`);
    expect(description).toContain(`maxAnimals\` (${B.maxAnimals.min}-${B.maxAnimals.max})`);
    expect(description).toContain('transitionDate < legacyAcceptedUntil');
    const withParam = (code: string, params: unknown): WireIssue[] => {
      const content = JSON.parse(JSON.stringify(seed)) as {
        rules: Record<string, { params: unknown }>;
      };
      content.rules[code]!.params = params;
      return wireIssues(RulesVersionContentSchema, content);
    };
    const cases: [string, Record<string, unknown>, string, number, number][] = [
      ['RULE-RAB-2', { minAgeDays: 366 }, 'minAgeDays', B.minAgeDays.min, B.minAgeDays.max],
      ['RULE-RAB-3', { waitingDays: 91 }, 'waitingDays', B.waitingDays.min, B.waitingDays.max],
      ['RULE-NB-1', { maxAnimals: 21 }, 'maxAnimals', B.maxAnimals.min, B.maxAnimals.max],
      ['RULE-NB-1', { maxAnimals: 0 }, 'maxAnimals', B.maxAnimals.min, B.maxAnimals.max],
    ];
    for (const [code, params, key, min, max] of cases) {
      const issues = withParam(code, params);
      expect(issues, `${code} ${key}`).toContainEqual({
        path: `rules.${code}.params.${key}`,
        code: 'out_of_bounds',
        params: { min, max },
      });
    }
    // dates inside the content window: `invalid_date`, then `out_of_range`
    const dates = withParam('RULE-PSP-1', {
      transitionDate: '2026-02-30',
      legacyAcceptedUntil: '2101-01-01',
    });
    expect(dates.map((i) => i.code).sort()).toEqual(['invalid_date', 'out_of_range']);
    // date order of RULE-PSP-1
    expect(
      withParam('RULE-PSP-1', {
        transitionDate: '2026-02-03',
        legacyAcceptedUntil: '2026-02-03',
      }).map((i) => `${i.path}:${i.code}`),
    ).toEqual(['rules.RULE-PSP-1.params.legacyAcceptedUntil:date_order']);
  });

  it('[FR-200] the rules map holds exactly the engine rule codes (`unknown_rule`, `missing_rule`) and every destination has a zone', () => {
    const content = JSON.parse(JSON.stringify(seed)) as {
      rules: Record<string, unknown>;
      countryZones: Record<string, string>;
      coverage: { destinations: string[] };
    };
    const extra = { ...content, rules: { ...content.rules, 'RULE-NOPE-1': {} } };
    expect(wireIssues(RulesVersionContentSchema, extra)).toContainEqual(
      expect.objectContaining({ path: 'rules.RULE-NOPE-1', code: 'unknown_rule' }),
    );
    const { 'RULE-NB-1': _dropped, ...rest } = content.rules;
    expect(wireIssues(RulesVersionContentSchema, { ...content, rules: rest })).toContainEqual(
      expect.objectContaining({ path: 'rules.RULE-NB-1', code: 'missing_rule' }),
    );
    const dest = content.coverage.destinations[0]!;
    const { [dest]: _zone, ...zones } = content.countryZones;
    expect(
      wireIssues(RulesVersionContentSchema, { ...content, countryZones: zones }),
    ).toContainEqual(
      expect.objectContaining({ path: `countryZones.${dest}`, code: 'missing_zone' }),
    );
    expect(
      wireIssues(RulesVersionContentSchema, {
        ...content,
        countryZones: { ...content.countryZones, [dest]: 'Mars/Base' },
      }),
    ).toContainEqual(
      expect.objectContaining({ path: `countryZones.${dest}`, code: 'invalid_zone' }),
    );
    expect(String(asObj(schemas.RulesVersionContent, 'c').description)).toContain(
      "engine's rule codes",
    );
  });

  it('[NFR-032] the issue codes written in the contract are the shared list, each emitted by the code', () => {
    const desc = String(
      asObj(asObj(asObj(schemas.ValidationIssue, 'v').properties, 'p').code, 'c').description,
    );
    const listed = [
      ...desc.matchAll(
        /\b(out_of_range|out_of_bounds|unknown_rule|missing_rule|unknown_country|missing_zone|invalid_zone|missing_translation|invalid_characters|invalid_link|date_order|not_verified|justification_required|no_changes)\b/g,
      ),
    ].map((m) => m[1]!);
    expect([...new Set(listed)].sort()).toEqual([...RULES_ISSUE_CODES].sort());
    for (const code of RULES_ISSUE_CODES) {
      expect(productionSource, code).toMatch(new RegExp(`['"]${code}['"]`));
    }
    expect(desc).toContain('header.If-Match');
    expect(desc).toMatch(/`required` or `invalid_format`/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Error model
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 009 error model [NFR-032]', () => {
  const detailProps = asObj(
    asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details,
    'details',
  );
  const reasonNode = asObj(asObj(detailProps.properties, 'dp').reason, 'reason');

  it('[NFR-032] ErrorCode enum equals the shared ERROR_CODES, in order, and the 008 enum (009 adds no code)', () => {
    const contract = asObj(schemas.ErrorCode, 'ec').enum as string[];
    expect(contract).toEqual([...ERROR_CODES]);
    expect([...contract].sort()).toEqual([...ErrorCodeSchema.options].sort());
    expect(contract).toEqual(asObj(schemas008.ErrorCode, 'ec008').enum);
    expect(info).toContain('No new error code');
  });

  it('[NFR-032] ApiError.details.reason is the 6 reasons of 009, each emitted as a RESOURCE_READ_ONLY reason', () => {
    expect(reasonNode.enum).toEqual([...RULES_ERROR_REASONS]);
    for (const r of RULES_ERROR_REASONS) {
      expect(productionSource, r).toMatch(new RegExp(`reason: '${r}'`));
    }
    expect(
      String(
        asObj(components.responses, 'r').Conflict &&
          JSON.stringify(asObj(components.responses, 'r').Conflict),
      ),
    ).toContain('VERSION_CONFLICT');
    for (const r of RULES_ERROR_REASONS) {
      expect(JSON.stringify(asObj(components.responses, 'r').Conflict), r).toContain(r);
    }
  });

  it('[NFR-032] ValidationIssue and ApiError keep the platform shape (path of strings and integers, strict, params open)', () => {
    const issue = norm(schemas.ValidationIssue, contractResolver);
    expect(issue.required).toEqual(['code', 'path']);
    expect(issue.closed).toBe(true);
    expect(norm(asObj(issue.props, 'p').params, contractResolver).closed).toBe(false);
    const apiError = norm(schemas.ApiError, contractResolver);
    expect(apiError.required).toEqual(['code', 'message']);
    expect(apiError.closed).toBe(true);
    expect(detailProps.properties).toHaveProperty('version');
    expect(detailProps.properties).toHaveProperty('current');
  });

  it('[NFR-032] the rate-limit scopes written in the contract are the shared scopes, with the documented numbers', () => {
    const description = String(
      asObj(asObj(components.responses, 'r').RateLimited, 'rl').description,
    );
    expect(description).toContain(
      `\`${RULES_RATE_SCOPES.adminWriteSub}\` ${RULES_RATE_LIMITS.adminWriteSub.limit}/hour`,
    );
    expect(description).toContain(
      `\`${RULES_RATE_SCOPES.runSub}\` ${RULES_RATE_LIMITS.runSub.limit}/hour`,
    );
    expect(RULES_RATE_LIMITS.adminWriteSub.windowSec).toBe(3600);
    expect(RULES_RATE_LIMITS.runSub.windowSec).toBe(3600);
    expect(JSON.stringify(asObj(components.responses, 'r').RateLimited)).toContain('Retry-After');
    // writes use the write scope, runs the run scope
    const rl = readSource('services/api/src/rules/rate-limits.ts');
    expect(rl).toContain('RULES_RATE_SCOPES.adminWriteSub');
    expect(rl).toContain('RULES_RATE_SCOPES.runSub');
    expect(readSource('services/api/src/rules/routes/run.ts')).toContain('RULES_RUN_RATE_LIMIT');
    for (const f of ['create-draft', 'update-draft', 'discard-draft', 'publish', 'verify']) {
      expect(readSource(`services/api/src/rules/routes/${f}.ts`), f).toContain(
        'RULES_ADMIN_WRITE_RATE_LIMIT',
      );
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Additive changes to 002, 004 and 005
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 009 additions to the 002, 004 and 005 schemas [NFR-032] [FR-154] [FR-205]', () => {
  it('[FR-154] the dashboard `pets[].rabies` and the health status `rabies` are the RabiesSlot, and 009 documents both', () => {
    expect(info).toContain('`GET /v1/dashboard` (005): `pets[].rabies` is a `RabiesSlot`');
    expect(info).toContain(
      '`GET /v1/pets/{petId}/health-status` (005): `rabies` is a `RabiesSlot`',
    );
    expect(readSource('packages/shared/src/api/dashboard.ts')).toMatch(/rabies: RabiesSlotSchema/);
    expect(readSource('packages/shared/src/api/records.ts')).toMatch(/rabies: RabiesSlotSchema/);
  });

  it('[FR-154] `rabiesClassification.provisional` is now false: the record view says so for every classification', () => {
    expect(info).toContain('`rabiesClassification.provisional` is now `false`');
    const view = readSource('services/api/src/records/view.ts');
    expect(view).not.toMatch(/provisional: true/);
    expect(view.match(/provisional: false/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('[FR-202] AdminMe gains `capabilities.rulesCatalog` (optional boolean): documented, in Zod, emitted for rules-editor and admin', () => {
    expect(info).toContain('`capabilities.rulesCatalog` (optional boolean)');
    expect(
      AdminMeSchema.safeParse({ roles: ['rules-editor'], capabilities: { rulesCatalog: true } })
        .success,
    ).toBe(true);
    expect(
      AdminMeSchema.safeParse({ roles: ['support'], capabilities: { rulesCatalog: 'yes' } })
        .success,
    ).toBe(false);
    const z1 = zodJson(AdminMeSchema, false);
    const caps = norm(asObj(asObj(z1.node, 'n').properties, 'p').capabilities, z1.res);
    expect(Object.keys(caps.props!)).toContain('rulesCatalog');
    expect(norm(caps.props!.rulesCatalog, caps.res).types).toEqual(['boolean']);
    expect(caps.required).toEqual([]);
    expect(readSource('services/api/src/admin/me.ts')).toContain(
      "rulesCatalog: roles.includes('admin') || roles.includes('rules-editor')",
    );
  });

  it('[FR-205] the `rules_stale` notification type exists and the notification link pattern is `^/(app|admin)/`', () => {
    expect(info).toContain('type `rules_stale`; `link` pattern `^/(app|admin)/`');
    expect(NOTIFICATION_TYPES).toContain('rules_stale');
    expect(readSource('packages/shared/src/api/notifications.ts')).toContain(
      'link: z\n    .string()\n    .regex(/^\\/(app|admin)\\//)',
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, routers, CDK, staff roles
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 009 routes vs routers, CDK route tables and staff roles [NFR-032] [NFR-010] [NFR-013]', () => {
  const key = (r: { method: unknown; path: string }): string => `${String(r.method)} ${r.path}`;

  it('[NFR-032] the contract has the 10 operations of 009: 1 owner route, 1 public route, 8 staff routes', () => {
    expect(contractOps).toEqual(
      [
        'GET /v1/pets/{petId}/rabies-status',
        'GET /v1/public/rules',
        'GET /v1/admin/rules',
        'GET /v1/admin/rules/versions/{version}',
        'POST /v1/admin/rules/versions/{version}/verifications',
        'POST /v1/admin/rules/drafts',
        'PUT /v1/admin/rules/drafts/{version}',
        'DELETE /v1/admin/rules/drafts/{version}',
        'POST /v1/admin/rules/drafts/{version}/runs',
        'POST /v1/admin/rules/drafts/{version}/publish',
      ].sort(),
    );
    expect(ADMIN_OPS).toHaveLength(8);
    expect(contractOps.map((k) => String(operation(k).operationId)).sort()).toEqual(
      [
        'getRabiesStatus',
        'getPublicRules',
        'getRulesOverview',
        'getRulesVersion',
        'markRulesVerified',
        'createRulesDraft',
        'updateRulesDraft',
        'discardRulesDraft',
        'runReferenceCases',
        'publishRulesDraft',
      ].sort(),
    );
  });

  it('[NFR-032] the routers serve the 10 operations once each: rabies in api-records, 9 in api-rules', () => {
    const served = [...recordRoutes.map(key), ...rulesRoutes.map(key)].filter((k) =>
      contractOps.includes(k),
    );
    expect(served.sort()).toEqual(contractOps);
    expect(recordRoutes.map(key)).toContain(RABIES_OP);
    expect(rulesRoutes.map(key).sort()).toEqual(contractOps.filter((k) => k !== RABIES_OP));
    expect(rulesRoutes).toHaveLength(9);
  });

  it('[NFR-032] the CDK route tables serve the same operations', () => {
    const rules = RULES_ROUTES.map(key);
    expect(rules.sort()).toEqual(contractOps.filter((k) => k !== RABIES_OP));
    expect(RECORDS_ROUTES.map(key)).toContain(RABIES_OP);
    expect(RULES_ROUTES.filter((r) => r.public === true).map(key)).toEqual([
      PUBLIC_RULES_ROUTE_KEY,
    ]);
    expect(PUBLIC_RULES_ROUTE_KEY).toBe(PUBLIC_OP);
  });

  it('[NFR-032] no router of 001 to 008 serves a route of 009 except api-records for the rabies status', async () => {
    const { routes: pets } = await import('../../services/api/src/pets/handler.ts');
    const { routes: reminders } = await import('../../services/api/src/reminders/handler.ts');
    const { routes: admin } = await import('../../services/api/src/admin/handler.ts');
    const { routes: feedback } = await import('../../services/api/src/feedback/handler.ts');
    const served = new Set([...pets, ...reminders, ...admin, ...feedback].map(key));
    for (const k of contractOps) expect(served.has(k), k).toBe(false);
  });

  it('[NFR-010] only the public rules route is public: no authorizer in the synthesized template, the JWT authorizer on the 9 others', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    expect(operation(PUBLIC_OP).security).toEqual([]);
    expect(PUBLIC_ROUTES as readonly string[]).toContain(PUBLIC_OP);
    for (const k of contractOps.filter((x) => x !== PUBLIC_OP)) {
      expect(PUBLIC_ROUTES as readonly string[], k).not.toContain(k);
      expect('security' in operation(k), k).toBe(false);
      expect(statuses(k), k).toContain('401');
    }
    expect(statuses(PUBLIC_OP)).not.toContain('401');
    const built = synth({ env: 'dev' });
    const api = built.template('Api');
    const apiRoutes = Object.values(
      api.findResources('AWS::ApiGatewayV2::Route') as Record<string, { Properties: Json }>,
    ).map((r) => r.Properties);
    for (const k of contractOps) {
      const [method, path] = k.split(' ') as [string, string];
      const found = apiRoutes.filter((r) => r.RouteKey === `${method} ${path}`);
      expect(found, k).toHaveLength(1);
      if (k === PUBLIC_OP) {
        expect(found[0]!.AuthorizationType).toBe('NONE');
        expect(found[0]!.AuthorizerId).toBeUndefined();
      } else {
        expect(found[0]!.AuthorizationType).toBe('JWT');
        expect(found[0]!.AuthorizerId).toBeDefined();
      }
    }
  }, 180_000);

  it('[NFR-013] the 8 admin operations document 404 (never 403) and declare `x-staff-roles`; the others declare none', () => {
    for (const k of ADMIN_OPS) {
      expect(statuses(k), k).toContain('404');
      // 403 is the session guard (terms, account status); the staff guard answers 404 and the contract never says 403 for it
      expect(statuses(k), k).toContain('503');
      expect(
        String(asObj(asObj(components.responses, 'r').TermsAcceptanceRequired, 't').description),
      ).toBe('`TERMS_ACCEPTANCE_REQUIRED` or `FORBIDDEN` (account not active).');
      expect(staffRolesOf(k), k).toEqual(['rules-editor', 'admin']);
    }
    for (const k of contractOps.filter((x) => !ADMIN_OPS.includes(x))) {
      expect(staffRolesOf(k), k).toBeUndefined();
    }
    expect(info).toContain('gets 404 `NOT_FOUND` (never 403)');
  });

  /** The route file of each admin operation (its `staff: { roles }` option). */
  const ROUTE_FILE: Record<string, string> = {
    'GET /v1/admin/rules': 'overview',
    'GET /v1/admin/rules/versions/{version}': 'get-version',
    'POST /v1/admin/rules/versions/{version}/verifications': 'verify',
    'POST /v1/admin/rules/drafts': 'create-draft',
    'PUT /v1/admin/rules/drafts/{version}': 'update-draft',
    'DELETE /v1/admin/rules/drafts/{version}': 'discard-draft',
    'POST /v1/admin/rules/drafts/{version}/runs': 'run',
    'POST /v1/admin/rules/drafts/{version}/publish': 'publish',
  };

  it.each(ADMIN_OPS.map((k) => [k] as const))(
    '[NFR-013] %s: `x-staff-roles` equals the route options (RULES_STAFF_ROLES) and the cross-account registry',
    (k) => {
      const src = readSource(`services/api/src/rules/routes/${ROUTE_FILE[k]!}.ts`);
      expect(src).toMatch(/staff:\s*\{\s*roles:\s*RULES_STAFF_ROLES\s*\}/);
      expect([...RULES_STAFF_ROLES].sort()).toEqual([...staffRolesOf(k)!].sort());
      const entry = staffRoutes009.find((e) => e.routeKey === k);
      expect(entry, 'staffRoutes009 entry').toBeDefined();
      expect([...entry!.roles].sort()).toEqual([...staffRolesOf(k)!].sort());
    },
  );

  it('[NFR-013] the staff guard answers 404 to non-staff and to staff without the route role (support included), for every admin route', async () => {
    const roles = ['support', 'rules-editor', 'admin'] as const;
    const run = async (
      claimed: readonly string[],
      live: LiveStaff,
    ): Promise<'allowed' | 'not_found'> => {
      clearStaffCache();
      const guard = staffGuard({
        roles: RULES_STAFF_ROLES,
        readStaff: () => Promise.resolve(live),
      });
      const request = { context: { auth: { sub: SUB, groups: [...claimed] } } } as never;
      try {
        await (guard.before as (r: never) => Promise<void>)(request);
        return 'allowed';
      } catch (err) {
        expect(err).toBeInstanceOf(NotFoundError);
        return 'not_found';
      }
    };
    expect(await run([], { mfaEnabled: true, groups: [] })).toBe('not_found');
    for (const role of roles) {
      const expected = (staffRolesOf(ADMIN_OPS[0]!) ?? []).includes(role) ? 'allowed' : 'not_found';
      expect(await run([role], { mfaEnabled: true, groups: [role] }), role).toBe(expected);
      expect(await run([role], { mfaEnabled: true, groups: [] }), `${role} revoked`).toBe(
        'not_found',
      );
      expect(await run([role], { mfaEnabled: false, groups: [role] }), `${role} no MFA`).toBe(
        'not_found',
      );
    }
    expect(await run(['support'], { mfaEnabled: true, groups: ['support'] })).toBe('not_found');
  });

  it('[NFR-034] mutations on drafts require If-Match; verifications require Idempotency-Key; reads take neither', () => {
    for (const k of [
      'PUT /v1/admin/rules/drafts/{version}',
      'DELETE /v1/admin/rules/drafts/{version}',
      'POST /v1/admin/rules/drafts/{version}/publish',
    ]) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch')),
        k,
      ).toBe(true);
      expect(statuses(k), k).toContain('409');
      expect(statuses(k), k).toContain('400');
      expect(readSource(`services/api/src/rules/routes/${ROUTE_FILE[k]!}.ts`), k).toContain(
        'expectedVersion(',
      );
    }
    expect(
      paramRefs('POST /v1/admin/rules/versions/{version}/verifications').some((r) =>
        r.endsWith('/IdempotencyKey'),
      ),
    ).toBe(true);
    expect(readSource('services/api/src/rules/routes/verify.ts')).toContain('idempotencyKeyOf(');
    for (const k of contractOps.filter((x) => x.startsWith('GET '))) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch') || r.endsWith('/IdempotencyKey')),
        k,
      ).toBe(false);
    }
    expect(statuses('PUT /v1/admin/rules/drafts/{version}')).toEqual(
      expect.arrayContaining(['200', '400', '404', '409', '413', '429']),
    );
    expect(statuses('POST /v1/admin/rules/drafts')).toContain('201');
    expect(statuses('DELETE /v1/admin/rules/drafts/{version}')).toContain('204');
    expect(statuses('POST /v1/admin/rules/drafts/{version}/runs')).toContain('201');
  });

  it('[NFR-032] ETag on the version view and the draft writes; the rabies status is not cached; path parameters are declared', () => {
    for (const [k, status] of [
      ['GET /v1/admin/rules/versions/{version}', '200'],
      ['POST /v1/admin/rules/drafts', '201'],
      ['PUT /v1/admin/rules/drafts/{version}', '200'],
    ] as const) {
      const ok = asObj(asObj(operation(k).responses, k)[status], status);
      expect(JSON.stringify(ok.headers), k).toContain('ETag');
    }
    expect(String(operation(RABIES_OP).description)).toContain('`Cache-Control: no-store`');
    for (const [path, item] of Object.entries(paths)) {
      for (const [method, op] of Object.entries(asObj(item, path)).filter(([m]) =>
        METHODS.includes(m),
      )) {
        const declared = (((op as Json).parameters as Json[] | undefined) ?? []).map((p) =>
          String(p.$ref).replace(/^.*\//, ''),
        );
        for (const m of path.matchAll(/\{(\w+)\}/g)) {
          const name =
            m[1] === 'version' ? 'RulesVersionId' : `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}`;
          expect(declared, `${method} ${path} {${m[1]}}`).toContain(name);
        }
      }
    }
  });

  it('[NFR-021] the public route: `Cache-Control: public, max-age=300`, no draft, no editor names, throttled by the gateway', () => {
    expect(PUBLIC_CACHE_CONTROL).toBe(`public, max-age=${RULES_PUBLIC_MAX_AGE_SEC}`);
    expect(PUBLIC_CACHE_CONTROL).toBe('public, max-age=300');
    expect(PUBLIC_CACHE_CONTROL_PATTERN.test(PUBLIC_CACHE_CONTROL)).toBe(true);
    const ok = asObj(asObj(operation(PUBLIC_OP).responses, 'r')['200'], '200');
    expect(String(ok.description)).toContain('`Cache-Control: public, max-age=300`');
    expect(String(ok.description)).toContain('Drafts are never returned');
    expect(String(ok.description)).toContain('Editor names never appear');
    expect(statuses(PUBLIC_OP)).toEqual(expect.arrayContaining(['200', '400', '429', '503']));
    // the public views never carry an editor name or a staff sub (strict schemas, no such key)
    expect(Object.keys(PublicRuleSchema.shape)).not.toEqual(
      expect.arrayContaining(['by', 'byName']),
    );
    const publicView = readSource('services/api/src/rules/public-view.ts')
      .split(/\r?\n/)
      .filter((l) => !l.startsWith('//'))
      .join(' ');
    expect(publicView).not.toMatch(/byName|publishedBy|\.by\b/);
    expect(info).toContain('route throttle rate 5 / burst 10');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Decisions taken after the first review: the contract now says what the code does
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 009 as-built behaviour on the points decided after the first review [NFR-032] [FR-201] [FR-203]', () => {
  it('[FR-201] run and publish on a missing or discarded draft answer 409 `draft_not_found`, 404 only from the guard or a bad id', () => {
    for (const k of [
      'POST /v1/admin/rules/drafts/{version}/runs',
      'POST /v1/admin/rules/drafts/{version}/publish',
    ]) {
      expect(String(operation(k).description), k).toContain(
        '409 `RESOURCE_READ_ONLY` `draft_not_found`',
      );
      expect(String(operation(k).description).replace(/\s+/g, ' '), k).toContain(
        '404 only comes from the staff guard',
      );
      expect(statuses(k), k).toEqual(expect.arrayContaining(['404', '409']));
    }
    for (const f of ['run', 'publish']) {
      const src = readSource(`services/api/src/rules/routes/${f}.ts`);
      expect(src, f).toContain("reason: 'draft_not_found'");
      expect(src, f).not.toMatch(/stored === undefined\) throw new NotFoundError/);
    }
    // update and discard keep 404 for an id that was never used and 409 for a discarded one
    const common = readSource('services/api/src/rules/routes/draft-common.ts');
    expect(common).toContain(
      'catalog.usedVersions.includes(versionId) ? draftNotFound() : new NotFoundError()',
    );
  });

  it('[FR-201] run and publish on an incompatible engine answer 409 `engine_incompatible`, documented on both operations', () => {
    for (const f of ['run', 'publish']) {
      expect(readSource(`services/api/src/rules/routes/${f}.ts`), f).toContain(
        "reason: 'engine_incompatible'",
      );
    }
    for (const k of [
      'POST /v1/admin/rules/drafts/{version}/runs',
      'POST /v1/admin/rules/drafts/{version}/publish',
    ]) {
      expect(String(operation(k).description), k).toContain('409 `engine_incompatible`');
    }
  });

  it('[FR-203] the admin view strips `lastVerified.by` (the staff sub); the contract says it is stored and never returned', () => {
    const view = readSource('services/api/src/rules/admin-view.ts');
    expect(view).toContain('const { by: _by, ...rest } = rule.lastVerified');
    expect(view).toContain(
      '`sub` identifiers (`publishedBy`, `by`, `createdBy`) are never exposed by any view',
    );
    const lv = asObj(asObj(schemas.LastVerified, 'l').properties, 'lp');
    expect(String(asObj(lv.by, 'by').description)).toContain('never returned in any view');
  });

  it('[NFR-032] ValidationIssue codes `invalid_date` and `duplicate_id` are listed in the contract and emitted by 009 schemas', () => {
    const desc = String(
      asObj(asObj(asObj(schemas.ValidationIssue, 'v').properties, 'p').code, 'c').description,
    );
    for (const code of ['invalid_date', 'duplicate_id']) {
      expect(desc, code).toContain(code);
      expect(productionSource, code).toMatch(new RegExp(`['"]${code}['"]`));
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 009 [NFR-010] [NFR-013] [US-051] [US-068]', () => {
  const owner: OwnerIds = {
    ownerId: SUB,
    resourceIds: { petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ' },
  };

  it('[NFR-010] the shipped registry is valid and holds the rabies route once, answering 404 with a valid request', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
    const entries = crossAccountRegistry.filter((e) => e.routeKey === RABIES_OP);
    expect(entries).toHaveLength(1);
    const e = entries[0]!;
    expect(e.expectedStatus).toBe(404);
    const req = e.buildRequest(owner);
    expect(req.method).toBe('GET');
    expect(req.path).toBe(`/v1/pets/${owner.resourceIds.petId}/rabies-status?date=2026-12-01`);
    // the query is valid for the schema, so the 404 comes from the ownership check
    expect(
      createRabiesStatusQuerySchema('2026-12-01').safeParse({ date: '2026-12-01' }).success,
    ).toBe(true);
    // the ownership check comes first in the route
    const src = readSource('services/api/src/records/routes/rabies-status.ts');
    expect(src.indexOf('loadOwnedPet(')).toBeGreaterThan(-1);
    expect(src.indexOf('loadOwnedPet(')).toBeLessThan(
      src.indexOf('createRabiesStatusQuerySchema('),
    );
    expect(selfOnlyRoutes).not.toContain(RABIES_OP);
  });

  it('[NFR-013] the 8 admin routes are listed once, equal the contract admin operations, with valid well-formed requests', () => {
    expect(staffRoutes009.map((e) => e.routeKey).sort()).toEqual(ADMIN_OPS);
    expect(new Set(staffRoutes009.map((e) => e.routeKey)).size).toBe(8);
    for (const e of staffRoutes009) {
      const req = e.buildRequest(owner);
      expect(
        `${req.method} ${req.path.replace(/\/2026\.1(?=\/|$)/, '/{version}')}`,
        e.routeKey,
      ).toBe(e.routeKey.replace(/\{version\}/, '{version}'));
      const needsIfMatch = ['PUT', 'DELETE'].includes(req.method) || req.path.endsWith('/publish');
      expect(req.headers?.['if-match'] !== undefined, e.routeKey).toBe(needsIfMatch);
      expect(req.headers?.['idempotency-key'] !== undefined, e.routeKey).toBe(
        req.path.endsWith('/verifications'),
      );
    }
    const body = (k: string): unknown =>
      staffRoutes009.find((e) => e.routeKey === k)!.buildRequest(owner).body;
    expect(
      VerificationRequestSchema.safeParse(
        body('POST /v1/admin/rules/versions/{version}/verifications'),
      ).success,
    ).toBe(true);
    expect(
      PublishRequestSchema.safeParse(body('POST /v1/admin/rules/drafts/{version}/publish')).success,
    ).toBe(true);
    expect(DraftCreateSchema.safeParse(body('POST /v1/admin/rules/drafts')).success).toBe(true);
    expect(
      staffRoutes009
        .map((e) => e.buildRequest(owner).headers?.['idempotency-key'])
        .filter((k): k is string => k !== undefined)
        .every((k) => /^[A-Za-z0-9_-]{16,64}$/.test(k)),
    ).toBe(true);
  });

  it('[NFR-013] the denied roles of every admin route are computed from the contract: support only is always refused', () => {
    const all = ['support', 'rules-editor', 'admin'];
    for (const e of staffRoutes009) {
      expect(
        all.filter((r) => !(e.roles as readonly string[]).includes(r)),
        e.routeKey,
      ).toEqual(['support']);
    }
    // the public route is not an admin route: no entry
    expect(staffRoutes009.map((e) => e.routeKey)).not.toContain(PUBLIC_OP);
  });
});
