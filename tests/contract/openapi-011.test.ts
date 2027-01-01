// Contract test OpenAPI <-> Zod <-> router for slice 011 [NFR-010] [NFR-032] [FR-177] [FR-178] [FR-180] [FR-206] [US-059]
// [US-070] (T045).
// Parses specs/011-launch-readiness/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (api/reports.ts, api/metrics.ts), compared GENERICALLY (property
//     names, required keys, strictness, nullability, enums, bounds, union branches), never against a hard-coded list;
//   - the scalars, the enums and the limits written in the contract (shared limits and catalogue);
//   - the 2 operations against the Lambda routers (`api-reports`, `api-admin`), the CDK route tables and the synthesized
//     template (the JWT authorizer on every route, none public);
//   - the examples (each parses with its Zod schema) and the error model (codes, reasons, 415, 503 fail closed);
//   - the cross-account registry (the summary route, foreign `petId` -> 404) and the staff-role registry (support and
//     rules editor read the metrics and are refused on every configuration route).
// Disagreements between the contract and the code are NOT allow-listed here; a real one is marked `it.fails` with a
// comment that names both sides.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ERROR_CODES, ErrorCodeSchema } from '@truffe-pet-health/shared';
import { SetRolesSchema } from '@truffe-pet-health/shared/api/admin';
import { ApiErrorReasonSchema, PLATFORM_ERROR_REASONS } from '@truffe-pet-health/shared/api/errors';
import {
  DurationPercentileSchema,
  GoalSchema,
  METRIC_REASONS,
  MetricValueSchema,
  MetricsBenchmarkSchema,
  MetricsQuerySchema,
  MetricsResponseSchema,
  MonthMetricsSchema,
  RATIO_REASONS,
  RatioSchema,
  SpeciesCountsSchema,
  StockMetricsSchema,
} from '@truffe-pet-health/shared/api/metrics';
import { Id26Schema, YearMonthSchema } from '@truffe-pet-health/shared/api/pets';
import {
  SUMMARY_LANGUAGES,
  SUMMARY_SECTIONS,
  SummaryRequestSchema,
  SummarySectionSchema,
  VisitsPeriodSchema,
} from '@truffe-pet-health/shared/api/reports';
import { GOAL_DEFINITIONS, GOAL_IDS } from '@truffe-pet-health/shared/metrics/catalogue';
import {
  SUMMARY_LIMITS,
  SUMMARY_RATE_LIMIT,
  SUMMARY_RATE_SCOPE,
} from '@truffe-pet-health/shared/reports/limits';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { REPORTS_ROUTE_KEY } from '../../infra/lib/constructs/reports.ts';
import { ADMIN_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { synth } from '../../infra/test/helpers/synth.ts';
import { routes as adminRoutes, METRICS_PATH } from '../../services/api/src/admin/handler.ts';
import {
  routes as reportsRoutes,
  SUMMARY_FILENAME,
  SUMMARY_PATH,
} from '../../services/api/src/reports/handler.ts';
import {
  assertRegistryValid,
  crossAccountRegistry,
  selfOnlyRoutes,
  staffRoleRegistry011,
  staffRoutes008,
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
const readSource = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8');

const openapi = load('011-launch-readiness');
const openapi010 = load('010-travel-readiness');
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const schemas010 = asObj(asObj(openapi010.components, 'components010').schemas, 'schemas010');
const paths = asObj(openapi.paths, 'paths');
const info = String(asObj(openapi.info, 'info').description);
const contractResolver = makeContractResolver(schemas);

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

function diffsOfNode(name: string, node: unknown, zod: z.ZodType, inputOnly = false): string[] {
  const z1 = zodJson(zod, inputOnly);
  const diffs: string[] = [];
  compare(name, norm(node, contractResolver), norm(z1.node, z1.res), diffs, true);
  return diffs;
}
const diffsOf = (name: string, zod: z.ZodType, inputOnly = false): string[] =>
  diffsOfNode(name, schemas[name], zod, inputOnly);

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
/** Contract paths have no `/v1` prefix (the server URL carries it). */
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
const responseOf = (key: string, status: string): Json =>
  asObj(asObj(operation(key).responses, key)[status], status);
const jsonContent = (response: unknown): Json =>
  asObj(asObj(asObj(response, 'response').content, 'content')['application/json'], 'json');
const requestSchema = (key: string): unknown => jsonContent(operation(key).requestBody).schema;
const responseSchema = (key: string, status: string): unknown =>
  jsonContent(responseOf(key, status)).schema;
const props = (name: string): Json => asObj(asObj(schemas[name], name).properties, name);
const sharedResponse = (name: string): string =>
  JSON.stringify(asObj(components.responses, 'responses')[name]);

const SUMMARY_OP = 'POST /v1/pets/{petId}/summary';
const METRICS_OP = 'GET /v1/admin/metrics';

const ID = '01P99999999999999999999999';

function metricsExample(): z.infer<typeof MetricsResponseSchema> {
  const examples = asObj(schemas.MetricsResponse, 'MetricsResponse').examples as unknown[];
  expect(examples).toHaveLength(1);
  return MetricsResponseSchema.parse(examples[0]);
}

// ---------------------------------------------------------------------------------------------------------------
// Inventory of the component schemas
// ---------------------------------------------------------------------------------------------------------------

/** Object and union component schemas -> Zod mirror (compared generically, nested levels included). */
const MIRRORS: Record<string, { zod: z.ZodType; inputOnly?: boolean }> = {
  SummaryRequest: { zod: SummaryRequestSchema, inputOnly: true },
  MetricValue: { zod: MetricValueSchema },
  Ratio: { zod: RatioSchema },
  DurationPercentile: { zod: DurationPercentileSchema },
  SpeciesCounts: { zod: SpeciesCountsSchema },
  MonthMetrics: { zod: MonthMetricsSchema },
  StockMetrics: { zod: StockMetricsSchema },
  Goal: { zod: GoalSchema },
  MetricsResponse: { zod: MetricsResponseSchema },
};
/** Scalars and enums: checked below by samples (patterns, enum values). */
const SCALARS = ['Id26', 'Month', 'Instant', 'SummarySection'];
const MODEL_SCHEMAS = ['ErrorCode', 'ValidationIssue', 'ApiError'];

describe('openapi 011 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar or the error model', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(MIRRORS), ...SCALARS, ...MODEL_SCHEMAS].sort(),
    );
  });

  it('[NFR-032] the comparator detects drift (property, required, strictness, enum)', () => {
    expect(diffsOf('SpeciesCounts', SpeciesCountsSchema)).toEqual([]);
    const original = schemas.SpeciesCounts;
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = JSON.parse(JSON.stringify(original)) as Json;
      mutate(c);
      schemas.SpeciesCounts = c;
      try {
        expect(diffsOf('SpeciesCounts', SpeciesCountsSchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.SpeciesCounts = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').rabbit = { type: 'string' };
    }, /only in contract=\[rabbit\]/);
    check((c) => {
      c.required = ['dog', 'cat'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    const drifted = JSON.parse(JSON.stringify(schemas.MetricValue)) as Json;
    asObj(asObj(drifted.properties, 'p').reason, 'r').enum = ['not_collected'];
    expect(diffsOfNode('MetricValue', drifted, MetricValueSchema).join(' ; ')).toMatch(/enum/);
  });

  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      const m = MIRRORS[name]!;
      expect(diffsOf(name, m.zod, m.inputOnly ?? false)).toEqual([]);
    },
  );

  it('[NFR-032] the inline benchmark object is the Zod `MetricsBenchmarkSchema` and is nullable', () => {
    const benchmark = asObj(props('MetricsResponse').benchmark, 'benchmark');
    const branches = benchmark.oneOf as Json[];
    expect(branches).toHaveLength(2);
    expect(branches[0]).toEqual({ type: 'null' });
    expect(diffsOfNode('benchmark', branches[1], MetricsBenchmarkSchema)).toEqual([]);
    expect(MetricsResponseSchema.shape.benchmark.safeParse(null).success).toBe(true);
  });

  it('[NFR-032] the bodies of the routes are the component schemas; the query is `month` only', () => {
    expect(requestSchema(SUMMARY_OP)).toEqual({ $ref: '#/components/schemas/SummaryRequest' });
    expect(responseSchema(METRICS_OP, '200')).toEqual({
      $ref: '#/components/schemas/MetricsResponse',
    });
    const params = operation(METRICS_OP).parameters as Json[];
    expect(params).toHaveLength(1);
    expect(params[0]).toMatchObject({ name: 'month', in: 'query', required: false });
    expect(asObj(params[0], 'm').schema).toEqual({ $ref: '#/components/schemas/Month' });
    expect(Object.keys(MetricsQuerySchema.shape)).toEqual(['month']);
    expect(MetricsQuerySchema.safeParse({ month: '2027-02' }).success).toBe(true);
    expect(MetricsQuerySchema.safeParse({}).success).toBe(true);
    expect(MetricsQuerySchema.safeParse({ month: '2027-02', extra: 1 }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Scalars, enums and limits
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 011 scalars, enums and limits [NFR-032] [FR-177] [FR-206]', () => {
  const pattern = (name: string): RegExp => new RegExp(String(asObj(schemas[name], name).pattern));

  it('[NFR-032] enums of the contract are the shared lists', () => {
    expect(asObj(schemas.SummarySection, 's').enum).toEqual([...SUMMARY_SECTIONS]);
    expect(SummarySectionSchema.options).toEqual([...SUMMARY_SECTIONS]);
    expect(asObj(props('SummaryRequest').language, 'l').enum).toEqual([...SUMMARY_LANGUAGES]);
    expect(asObj(props('MetricValue').reason, 'r').enum).toEqual([...METRIC_REASONS]);
    expect(asObj(props('Ratio').reason, 'r').enum).toEqual([...RATIO_REASONS]);
    const goal = props('Goal');
    expect(asObj(goal.id, 'id').enum).toEqual([...GOAL_IDS]);
    expect(asObj(goal.kind, 'kind').enum).toEqual(['ratio', 'count', 'trend']);
    expect(asObj(goal.status, 'status').enum).toEqual(['met', 'not_met', 'not_enough_data']);
    const target = asObj(asObj(goal.target, 't').properties, 'tp');
    expect(asObj(target.comparator, 'c').enum).toEqual(['gte', 'lte', 'eq']);
    expect(asObj(props('MetricsResponse').collection, 'c').enum).toEqual(['enabled', 'disabled']);
  });

  it('[NFR-032] the visits period is 3, 6, 12, 24 or `all` (default 12)', () => {
    const period = asObj(props('SummaryRequest').visitsPeriodMonths, 'v');
    const [months, all] = period.oneOf as Json[];
    expect(months).toMatchObject({ type: 'integer', enum: [3, 6, 12, 24] });
    expect(all).toMatchObject({ type: 'string', const: 'all' });
    for (const ok of [3, 6, 12, 24, 'all']) {
      expect(VisitsPeriodSchema.safeParse(ok).success, String(ok)).toBe(true);
    }
    for (const bad of [0, 1, 9, 36, '12', 'All', null]) {
      expect(VisitsPeriodSchema.safeParse(bad).success, String(bad)).toBe(false);
    }
    expect(String(period.description)).toContain('Default 12');
  });

  it('[NFR-032] Id26 and Month patterns hold in Zod', () => {
    const cases: [string, z.ZodType, [string, boolean][]][] = [
      [
        'Id26',
        Id26Schema,
        [
          [ID, true],
          ['01P9999999999999999999999', false],
          [`${ID}0`, false],
          ['01I99999999999999999999999', false],
          ['', false],
        ],
      ],
      [
        'Month',
        YearMonthSchema,
        [
          ['2027-02', true],
          ['2027-12', true],
          ['2027-00', false],
          ['2027-13', false],
          ['2027-2', false],
          ['2027-02-01', false],
        ],
      ],
    ];
    for (const [name, zod, samples] of cases) {
      for (const [value, ok] of samples) {
        expect(pattern(name).test(value), `${name} contract ${value}`).toBe(ok);
        expect(zod.safeParse(value).success, `${name} zod ${value}`).toBe(ok);
      }
    }
  });

  it('[FR-177] the summary request bounds written in the contract are the shared limits', () => {
    const p = props('SummaryRequest');
    expect(asObj(p.sections, 'sections')).toMatchObject({
      minItems: 1,
      maxItems: SUMMARY_SECTIONS.length,
      uniqueItems: true,
    });
    expect(SUMMARY_SECTIONS).toHaveLength(7);
    const owner = asObj(p.owner, 'owner');
    const ownerProps = asObj(owner.properties, 'op');
    expect(asObj(ownerProps.name, 'n')).toMatchObject({
      minLength: 1,
      maxLength: SUMMARY_LIMITS.ownerNameMax,
    });
    expect(asObj(ownerProps.phone, 'ph')).toMatchObject({
      minLength: SUMMARY_LIMITS.ownerPhoneMin,
      maxLength: SUMMARY_LIMITS.ownerPhoneMax,
    });
    expect(owner.required).toEqual(['name', 'phone']);
  });

  it('[FR-177] [FR-178] request behaviour: sections 1 to 7 unique, closed object, owner optional and bounded', () => {
    const base = { language: 'en', sections: ['vaccinations'] };
    expect(SummaryRequestSchema.safeParse(base).success).toBe(true);
    expect(SummaryRequestSchema.safeParse({ ...base, sections: [] }).success).toBe(false);
    expect(
      SummaryRequestSchema.safeParse({ ...base, sections: ['vaccinations', 'vaccinations'] })
        .success,
    ).toBe(false);
    expect(SummaryRequestSchema.safeParse({ ...base, sections: ['medications'] }).success).toBe(
      false,
    );
    expect(SummaryRequestSchema.safeParse({ ...base, language: 'de' }).success).toBe(false);
    expect(SummaryRequestSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(SummaryRequestSchema.safeParse({ sections: ['visits'] }).success).toBe(false);
    expect(
      SummaryRequestSchema.safeParse({
        language: 'fr',
        sections: [...SUMMARY_SECTIONS],
        visitsPeriodMonths: 'all',
        owner: { name: 'a'.repeat(80), phone: '1'.repeat(30) },
      }).success,
    ).toBe(true);
    for (const owner of [
      { name: '', phone: '+33 6 12 34 56 78' },
      { name: 'a'.repeat(81), phone: '+33 6 12 34 56 78' },
      { name: 'Lea', phone: '12' },
      { name: 'Lea', phone: '1'.repeat(31) },
      { name: 'Lea' },
      { name: 'Lea', phone: '+33 6 12 34 56 78', email: 'x@y.z' },
    ]) {
      expect(
        SummaryRequestSchema.safeParse({ ...base, owner }).success,
        JSON.stringify(owner),
      ).toBe(false);
    }
    expect(String(asObj(props('SummaryRequest').owner, 'o').description)).toContain(
      'never stored or logged',
    );
  });

  it('[FR-206] the goal targets written in the contract example are the shared catalogue', () => {
    const example = metricsExample();
    for (const goal of example.goals) {
      const def = GOAL_DEFINITIONS[goal.id];
      expect(goal.kind, goal.id).toBe(def.kind);
      expect(goal.target, goal.id).toEqual(def.target);
    }
    expect(example.goals.map((g) => g.id)).toEqual([...GOAL_IDS]);
    expect(GOAL_IDS).toHaveLength(8);
    expect(asObj(props('MetricsResponse').goals, 'g')).toMatchObject({ minItems: 8, maxItems: 8 });
    // G7 is structural: always 0 by design (NFR-016)
    expect(asObj(props('Goal').structural, 's')).toMatchObject({ type: 'integer', const: 0 });
    expect(GoalSchema.safeParse({ ...example.goals[6], structural: 1 }).success).toBe(false);
    expect(GoalSchema.safeParse({ ...example.goals[6], structural: 0 }).success).toBe(true);
  });

  it('[FR-206] ratios are in [0, 1] and the duration buckets are the documented upper bounds', () => {
    const ok = { numerator: 1, denominator: 2, value: 0.5 };
    expect(RatioSchema.safeParse(ok).success).toBe(true);
    expect(RatioSchema.safeParse({ ...ok, value: 1.01 }).success).toBe(false);
    expect(RatioSchema.safeParse({ ...ok, value: -0.1 }).success).toBe(false);
    expect(
      RatioSchema.safeParse({
        numerator: null,
        denominator: null,
        value: null,
        reason: 'window_not_complete',
      }).success,
    ).toBe(true);
    expect(
      MetricValueSchema.safeParse({ value: null, reason: 'window_not_complete' }).success,
    ).toBe(false);
    expect(DurationPercentileSchema.safeParse({ upperBoundSeconds: 45.5 }).success).toBe(false);
    expect(
      DurationPercentileSchema.safeParse({ upperBoundSeconds: null, overMax: true }).success,
    ).toBe(true);
    const description = String(
      asObj(props('DurationPercentile').upperBoundSeconds, 'u').description,
    );
    const catalogue = readSource('packages/shared/src/metrics/catalogue.ts');
    for (const seconds of [15, 30, 45, 60, 90, 120, 180, 300, 600]) {
      expect(description, String(seconds)).toContain(String(seconds));
      expect(catalogue, String(seconds)).toMatch(new RegExp(`\\b${seconds}\\b`));
    }
  });

  it('[FR-206] [NFR-010] the response holds no personal data field', () => {
    const names = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
          if (k === 'properties' && v && typeof v === 'object') {
            for (const p of Object.keys(v)) names.add(p);
          }
          if (k !== 'examples') walk(v);
        }
      }
    };
    for (const n of ['MetricsResponse', 'MonthMetrics', 'StockMetrics', 'Goal']) walk(schemas[n]);
    for (const personal of [
      'emailAddress',
      'userId',
      'sub',
      'name',
      'petId',
      'phone',
      'petName',
      'ownerId',
    ]) {
      expect(names.has(personal), personal).toBe(false);
    }
    // the bounce and complaint counters are aggregates, not addresses
    expect(names.has('bounces')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Examples
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 011 examples [NFR-032]', () => {
  it('[NFR-032] every request example of the summary route parses with `SummaryRequestSchema`', () => {
    const examples = asObj(jsonContent(operation(SUMMARY_OP).requestBody).examples, 'examples');
    expect(Object.keys(examples).sort()).toEqual(['englishThreeSections', 'withOwner']);
    for (const [name, ex] of Object.entries(examples)) {
      expect(SummaryRequestSchema.safeParse(asObj(ex, name).value).success, name).toBe(true);
    }
    const en = SummaryRequestSchema.parse(asObj(examples.englishThreeSections, 'en').value);
    expect(en.sections).toEqual(['vaccinations', 'conditions', 'contacts']);
    expect(en.owner).toBeUndefined();
    const withOwner = SummaryRequestSchema.parse(asObj(examples.withOwner, 'wo').value);
    expect(withOwner.sections).toEqual([...SUMMARY_SECTIONS]);
    expect(withOwner.visitsPeriodMonths).toBe(12);
    expect(withOwner.owner?.phone).toBe('+33 6 12 34 56 78');
  });

  it('[NFR-032] the MetricsResponse example parses, is strict and its months are consecutive', () => {
    const ex = metricsExample();
    expect(ex.month).toBe('2027-02');
    expect(ex.previousMonth).toBe('2027-01');
    expect(ex.current.month).toBe(ex.month);
    expect(ex.previous.month).toBe(ex.previousMonth);
    expect(ex.goals).toHaveLength(8);
    expect(ex.benchmark).toEqual({
      modelId: 'eu.amazon.nova-lite-v1:0',
      reportRef: 'docs/quality/011-launch-readiness/benchmark-nova-lite.md',
      passedOn: '2027-01-05',
      synthetic: false,
    });
    // a month not collected is a null value with a reason, never a zero
    expect(ex.previous.signups).toEqual({ value: null, reason: 'not_collected' });
    expect(ex.current.remindersSent.email).toEqual({ value: null, reason: 'email_disabled' });
    expect(MetricsResponseSchema.safeParse({ ...ex, extra: 1 }).success).toBe(false);
    expect(MetricsResponseSchema.safeParse({ ...ex, goals: ex.goals.slice(1) }).success).toBe(
      false,
    );
    expect(MetricsResponseSchema.safeParse({ ...ex, benchmark: null }).success).toBe(true);
    const { signups: _signups, ...withoutSignups } = ex.current;
    expect(MonthMetricsSchema.safeParse(withoutSignups).success).toBe(false);
    expect(StockMetricsSchema.safeParse(ex.stock).success).toBe(true);
    expect(ex.aiSpend.ratio).toBeCloseTo(ex.aiSpend.spentUsd / ex.aiSpend.capUsd, 3);
  });

  it('[NFR-032] the instants of the contract are UTC `Z`', () => {
    expect(String(asObj(schemas.Instant, 'i').description)).toContain('UTC with `Z`');
    const ex = metricsExample();
    expect(ex.collectedFrom).toMatch(/Z$/);
    expect(ex.stock.since).toMatch(/Z$/);
  });

  it('[FR-177] `visitsPeriodMonths` is described as used only with `visits`; the schema accepts it without', () => {
    expect(String(asObj(props('SummaryRequest').visitsPeriodMonths, 'v').description)).toContain(
      'Used only when `visits` is selected',
    );
    expect(
      SummaryRequestSchema.safeParse({
        language: 'en',
        sections: ['contacts'],
        visitsPeriodMonths: 6,
      }).success,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Error model
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 011 error model [NFR-032]', () => {
  const apiError = asObj(schemas.ApiError, 'ae');
  const detailProps = asObj(asObj(apiError.properties, 'p').details, 'details');
  const reasonNode = asObj(asObj(detailProps.properties, 'dp').reason, 'reason');

  it('[NFR-032] ErrorCode enum equals the shared ERROR_CODES, in order, and is the 010 enum (UNSUPPORTED_MEDIA_TYPE is already in it)', () => {
    const contract = asObj(schemas.ErrorCode, 'ec').enum as string[];
    expect(contract).toEqual([...ERROR_CODES]);
    expect([...contract].sort()).toEqual([...ErrorCodeSchema.options].sort());
    const previous = asObj(schemas010.ErrorCode, 'ec010').enum as string[];
    expect(contract).toEqual(previous);
    expect(contract).toContain('UNSUPPORTED_MEDIA_TYPE');
  });

  it('[NFR-032] ApiError.details.reason lists the 2 platform reasons of 011, valid wire reasons emitted by the code', () => {
    expect(reasonNode.enum).toEqual([...PLATFORM_ERROR_REASONS]);
    for (const r of reasonNode.enum as string[]) {
      expect(ApiErrorReasonSchema.safeParse(r).success, r).toBe(true);
    }
    expect(readSource('services/api/src/reports/handler.ts')).toContain(
      "reason: 'summary_too_large'",
    );
    expect(readSource('packages/shared/src/api/errors.ts')).toContain(
      "'rate_limit_store_unavailable'",
    );
  });

  it('[NFR-032] ValidationIssue and ApiError keep the platform shape (strict, path and code required)', () => {
    const issue = norm(schemas.ValidationIssue, contractResolver);
    expect(issue.required).toEqual(['code', 'path']);
    expect(issue.closed).toBe(true);
    const ae = norm(schemas.ApiError, contractResolver);
    expect(ae.required).toEqual(['code', 'message']);
    expect(ae.closed).toBe(true);
    expect(asObj(detailProps.properties, 'dp')).toHaveProperty('issues');
  });

  it('[CL-27a] 415 is documented on the summary route and the code is a shared error code', () => {
    expect(statuses(SUMMARY_OP)).toContain('415');
    expect(ERROR_CODES).toContain('UNSUPPORTED_MEDIA_TYPE');
    expect(sharedResponse('UnsupportedMediaType')).toContain('UNSUPPORTED_MEDIA_TYPE');
    expect(info).toContain('UNSUPPORTED_MEDIA_TYPE');
  });

  it('[CL-26] [NFR-011] the summary scope is `summary-pdf-sub`, 20 per hour per account, fail closed, with Retry-After', () => {
    const limited = sharedResponse('RateLimited');
    expect(limited).toContain(`\`${SUMMARY_RATE_SCOPE}\``);
    expect(limited).toContain(`${SUMMARY_RATE_LIMIT.max} per hour`);
    expect(limited).toContain('Retry-After');
    expect(SUMMARY_RATE_LIMIT).toEqual({ max: 20, windowSeconds: 3_600, failOpen: false });
    const handler = readSource('services/api/src/reports/handler.ts');
    expect(handler).toContain('scope: SUMMARY_RATE_SCOPE');
    expect(handler).toContain('failOpen: SUMMARY_RATE_LIMIT.failOpen');
    expect(handler).toContain('rateLimit: [SUMMARY_RATE_LIMIT_OPTIONS]');
    const s503 = responseOf(SUMMARY_OP, '503');
    expect(JSON.stringify(s503.headers)).toContain('RetryAfter');
    expect(String(s503.description)).toContain('summary_too_large');
    expect(String(s503.description)).toContain('rate_limit_store_unavailable');
    expect(info).toContain('summary PDF');
    expect(info).toContain('rate_limit_store_unavailable');
  });

  it('[FR-177] the 4 MB guard of the contract is the shared limit', () => {
    expect(String(responseOf(SUMMARY_OP, '503').description)).toContain('above 4 MB');
    expect(SUMMARY_LIMITS.maxPdfBytes).toBe(4 * 1024 * 1024);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, router, CDK
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 011 routes vs router, CDK route table and statuses [NFR-032] [NFR-010]', () => {
  const key = (r: { method: unknown; path: string }): string => `${String(r.method)} ${r.path}`;

  it('[NFR-032] the contract has the 2 operations of 011, and the path constants are the contract paths', () => {
    expect(contractOps).toEqual([METRICS_OP, SUMMARY_OP].sort());
    expect(contractOps.map((k) => String(operation(k).operationId)).sort()).toEqual([
      'generateHealthSummary',
      'getAdminMetrics',
    ]);
    expect(SUMMARY_PATH).toBe('/v1/pets/{petId}/summary');
    expect(METRICS_PATH).toBe('/v1/admin/metrics');
    expect(REPORTS_ROUTE_KEY).toBe(SUMMARY_OP);
  });

  it('[NFR-032] the routers serve the operations once each, and only where they belong', () => {
    expect(reportsRoutes.map(key)).toEqual([SUMMARY_OP]);
    expect(adminRoutes.map(key).filter((k) => k === METRICS_OP)).toEqual([METRICS_OP]);
    expect(adminRoutes.some((r) => key(r) === SUMMARY_OP)).toBe(false);
  });

  it('[NFR-032] the CDK route tables serve the same operations, none public', () => {
    expect(ADMIN_ROUTES.map(key)).toContain(METRICS_OP);
    for (const k of contractOps) expect(PUBLIC_ROUTES as readonly string[], k).not.toContain(k);
  });

  it('[NFR-010] every route needs the JWT authorizer: no `security` override, 401 documented, JWT in the synthesized template', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const k of contractOps) {
      expect('security' in operation(k), k).toBe(false);
      expect(statuses(k), k).toContain('401');
    }
    const built = synth({ env: 'dev' });
    const apiRoutes = Object.values(
      built.template('Api').findResources('AWS::ApiGatewayV2::Route') as Record<
        string,
        { Properties: Json }
      >,
    ).map((r) => r.Properties);
    for (const k of contractOps) {
      const found = apiRoutes.filter((r) => r.RouteKey === k);
      expect(found, k).toHaveLength(1);
      expect(found[0]!.AuthorizationType, k).toBe('JWT');
      expect(found[0]!.AuthorizerId, k).toBeDefined();
    }
  }, 180_000);

  it('[NFR-010] a foreign or deleting `petId` answers 404 (never 403): the summary documents 404, the metrics route 404 is the staff guard', () => {
    expect(statuses(SUMMARY_OP)).toContain('404');
    expect(statuses(METRICS_OP)).toContain('404');
    expect(sharedResponse('NotFound')).toContain('pet of another user');
    expect(info).toContain('(never 403, NFR-010)');
  });

  it('[NFR-032] the documented statuses of each operation', () => {
    expect(statuses(SUMMARY_OP).sort()).toEqual([
      '200',
      '400',
      '401',
      '404',
      '409',
      '415',
      '429',
      '503',
    ]);
    expect(statuses(METRICS_OP).sort()).toEqual(['200', '400', '401', '404']);
    expect('requestBody' in operation(METRICS_OP)).toBe(false);
    expect(asObj(operation(SUMMARY_OP).requestBody, 'rb').required).toBe(true);
    expect(sharedResponse('TermsRequired')).toContain('TERMS_ACCEPTANCE_REQUIRED');
  });

  it('[FR-177] [FR-180] the 200 of the summary is a binary PDF with the attachment filename and no-store', () => {
    const ok = responseOf(SUMMARY_OP, '200');
    const content = asObj(ok.content, 'c');
    expect(Object.keys(content)).toEqual(['application/pdf']);
    expect(asObj(asObj(content['application/pdf'], 'pdf').schema, 's')).toEqual({
      type: 'string',
      format: 'binary',
    });
    const headers = asObj(ok.headers, 'h');
    expect(asObj(asObj(headers['Content-Disposition'], 'cd').schema, 's').const).toBe(
      `attachment; filename="${SUMMARY_FILENAME}"`,
    );
    expect(asObj(asObj(headers['Cache-Control'], 'cc').schema, 's').const).toBe('no-store');
    const handler = readSource('services/api/src/reports/handler.ts');
    expect(handler).toContain("'cache-control': 'no-store'");
    expect(handler).toContain('isBase64Encoded: true');
    expect(SUMMARY_FILENAME).toBe('health-summary.pdf');
  });

  it('[FR-206] the metrics route is a read: `month` query only, no-store, aggregates only', () => {
    const ok = responseOf(METRICS_OP, '200');
    expect(String(ok.description)).toContain('Cache-Control: no-store');
    expect(String(ok.description)).toContain('no personal data');
    expect(readSource('services/api/src/admin/metrics.ts')).toContain('MetricsQuerySchema');
    const param = asObj((operation(METRICS_OP).parameters as Json[])[0], 'p');
    expect(String(param.description)).toContain('12 months before');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 011 [NFR-010] [US-059]', () => {
  const owner: OwnerIds = {
    ownerId: '11111111-2222-4333-8444-555555555555',
    resourceIds: { petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ' },
  };
  const entries = crossAccountRegistry.filter((e) => e.routeKey === SUMMARY_OP);

  it('[NFR-010] the shipped registry is valid and holds the summary route once, answering 404', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
    expect(entries).toHaveLength(1);
    expect(entries[0]!.expectedStatus).toBe(404);
    expect(selfOnlyRoutes).not.toContain(SUMMARY_OP);
  });

  it('[NFR-010] a foreign `petId` request is the contract path with a valid body (the 404 comes from ownership)', () => {
    const req = entries[0]!.buildRequest(owner);
    expect(req.method).toBe('POST');
    expect(req.path).toBe(`/v1/pets/${owner.resourceIds.petId}/summary`);
    expect(`${req.method} ${req.path.replace(owner.resourceIds.petId!, '{petId}')}`).toBe(
      SUMMARY_OP,
    );
    expect(SummaryRequestSchema.safeParse(req.body).success).toBe(true);
    expect(Id26Schema.safeParse(owner.resourceIds.petId).success).toBe(true);
  });

  it('[NFR-010] ownership is checked before anything is rendered, and a pet being deleted is a 404 too', () => {
    expect(readSource('services/api/src/reports/data.ts')).toMatch(/deleting/);
    const handler = readSource('services/api/src/reports/handler.ts');
    expect(handler.indexOf('loadSummaryData(')).toBeGreaterThan(-1);
    expect(handler.indexOf('loadSummaryData(')).toBeLessThan(
      handler.indexOf('renderSummaryPdf(model)'),
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Staff-role registry
// ---------------------------------------------------------------------------------------------------------------

describe('staff-role registry of slice 011 [NFR-010] [FR-206] [US-070]', () => {
  const owner: OwnerIds = {
    ownerId: '11111111-2222-4333-8444-555555555555',
    resourceIds: {},
  };
  const roleList = (source: string): string[] =>
    [...readSource(source).matchAll(/staff:\s*\{\s*roles:\s*\[([^\]]*)\]/g)].flatMap((m) =>
      [...m[1]!.matchAll(/'([a-z-]+)'/g)].map((x) => x[1]!),
    );

  it('[FR-206] the metrics route is the only read of the registry, open to support, rules-editor and admin', () => {
    const reads = staffRoleRegistry011.filter((e) => e.kind === 'read');
    expect(reads.map((e) => e.routeKey)).toEqual([METRICS_OP]);
    expect([...reads[0]!.roles].sort()).toEqual(['admin', 'rules-editor', 'support']);
    expect(roleList(reads[0]!.source).sort()).toEqual(['admin', 'rules-editor', 'support']);
  });

  it('[NFR-010] every configuration route is reserved to `admin` (support and rules-editor are refused)', () => {
    const configuration = staffRoleRegistry011.filter((e) => e.kind === 'configuration');
    expect(configuration.map((e) => e.routeKey).sort()).toEqual(
      [
        'GET /v1/admin/ai-config',
        'GET /v1/admin/audit',
        'PUT /v1/admin/ai-config',
        'PUT /v1/admin/users/{userId}/roles',
      ].sort(),
    );
    for (const e of configuration) {
      expect(e.roles, e.routeKey).toEqual(['admin']);
      expect(roleList(e.source), e.routeKey).toContain('admin');
    }
    for (const source of [
      'services/api/src/admin/ai-config.ts',
      'services/api/src/admin/roles.ts',
      'services/api/src/admin/audit-log.ts',
    ]) {
      const declared = roleList(source);
      expect(declared, source).not.toHaveLength(0);
      expect(new Set(declared), source).toEqual(new Set(['admin']));
    }
  });

  it('[NFR-010] the registry routes exist once in the api-admin router and in the CDK table', () => {
    const keys = staffRoleRegistry011.map((e) => e.routeKey);
    expect(new Set(keys).size).toBe(keys.length);
    const routerKeys = adminRoutes.map((r) => `${String(r.method)} ${r.path}`);
    const cdkKeys = ADMIN_ROUTES.map((r) => `${String(r.method)} ${r.path}`);
    for (const k of keys) {
      expect(routerKeys, k).toContain(k);
      expect(cdkKeys, k).toContain(k);
    }
  });

  it('[NFR-010] requests are well-formed: the AI config ones are the 008 entries and the roles body parses', () => {
    for (const e of staffRoleRegistry011) {
      const req = e.buildRequest(owner);
      expect(`${req.method} ${req.path.replace(owner.ownerId, '{userId}')}`, e.routeKey).toBe(
        e.routeKey,
      );
      expect(req.headers?.['if-match'] !== undefined, e.routeKey).toBe(
        req.path.endsWith('/ai-config') && req.method === 'PUT',
      );
    }
    for (const routeKey of ['GET /v1/admin/ai-config', 'PUT /v1/admin/ai-config']) {
      const a = staffRoleRegistry011.find((e) => e.routeKey === routeKey)!.buildRequest(owner);
      const b = staffRoutes008.find((e) => e.routeKey === routeKey)!;
      expect(b.roles, routeKey).toEqual(['admin']);
      expect(a.method).toBe(b.buildRequest(owner).method);
      expect(a.path).toBe(b.buildRequest(owner).path);
    }
    const put = staffRoleRegistry011
      .find((e) => e.routeKey === 'PUT /v1/admin/users/{userId}/roles')!
      .buildRequest(owner);
    expect(SetRolesSchema.safeParse(put.body).success).toBe(true);
  });

  it('[NFR-010] a staff member without the route role gets the plain 404 of the staff guard', () => {
    const guard = readSource('services/api/src/platform/middleware/staff-guard.ts');
    expect(guard).toContain("throw notFound('no allowed role in token')");
    expect(guard).not.toMatch(/ForbiddenError|FORBIDDEN/);
  });

  it('[NFR-010] [FR-190] the metrics route answers 404 `NOT_FOUND` to a caller without the staff role or MFA, never 403', () => {
    expect(String(responseOf(METRICS_OP, '404').description)).toContain('NOT_FOUND');
    expect(Object.keys(asObj(operation(METRICS_OP).responses, METRICS_OP))).not.toContain('403');
    const guard = readSource('services/api/src/platform/middleware/staff-guard.ts');
    expect(guard).not.toMatch(/ForbiddenError|STAFF_MFA_REQUIRED/);
  });
});

describe('openapi 011 additive changes [CL-26] [CL-27a]', () => {
  it('[NFR-032] the contract lists the fail-closed scopes and the 415 change for every earlier operation', () => {
    for (const scope of [
      'sign-up',
      'verification resend',
      'password reset start',
      'uploads',
      'import submit and retry',
      'export request',
      'feedback create',
      'summary PDF',
      'admin AI config',
    ]) {
      expect(info, scope).toContain(scope);
    }
    expect(info).toContain('Retry-After');
    expect(info).toContain('`Content-Type` is not `application/json`');
  });
});
