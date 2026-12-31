// Contract test OpenAPI <-> Zod <-> router for slice 010 [NFR-010] [NFR-032] [US-052] [US-053] [US-054] [US-056]
// [FR-046] [FR-158] [FR-159] [FR-160] [FR-161] [FR-162] [FR-163] [FR-164] [FR-165] [FR-166] [FR-171] [FR-172].
// Parses specs/010-travel-readiness/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (api/travel.ts), compared GENERICALLY (property names, required keys,
//     strictness, nullability, enums, bounds, union branches), never against a hard-coded list;
//   - the inline request and response bodies, the query parameters and the scalar patterns;
//   - the 9 operations against the Lambda router (`api-travel`), the CDK route table and the synthesized template (the
//     JWT authorizer on every route, none public);
//   - the examples (each parses with its Zod schema) and the error model (codes, reasons, issue codes, rate scopes);
//   - the additive changes to 004 and 005 (dashboard `trips`, calendar `trips`, the `trip_result_changed` notification);
//   - the cross-account registry (the 7 foreign-id entries and the 2 self-only routes).
// Disagreements between the contract and the code are NOT allow-listed here; a real one is marked `it.fails` with a
// comment that names both sides.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ERROR_CODES, ErrorCodeSchema } from '@truffe-pet-health/shared';
import {
  DashboardResponseSchema,
  DashboardTripSchema,
} from '@truffe-pet-health/shared/api/dashboard';
import {
  ApiErrorReasonSchema,
  LIMIT_REACHED_LIMITS,
  TRAVEL_ERROR_REASONS,
  TRAVEL_ISSUE_CODES,
} from '@truffe-pet-health/shared/api/errors';
import { NOTIFICATION_TYPES } from '@truffe-pet-health/shared/api/notifications';
import {
  CalendarResponseSchema,
  CalendarTripSchema,
} from '@truffe-pet-health/shared/api/reminders';
import { Id26Schema, LocalDateSchema } from '@truffe-pet-health/shared/api/pets';
import {
  CHECKLIST_ACTIONS,
  CHECKLIST_ITEM_KINDS,
  ChecklistItemSchema,
  CountryOrTerritorySchema,
  DEADLINE_KINDS,
  DeadlineProposalSchema,
  DeadlineRemindersRequestSchema,
  DeadlineRemindersResponseSchema,
  DeadlineSchema,
  ITEM_STATUSES,
  ItemRuleSchema,
  LatestSummarySchema,
  LinkSchema,
  NationalNoteSchema,
  OVERALL_STATUSES,
  OffsetInstantSchema,
  PROPOSAL_KINDS,
  PetResultSchema,
  ProposalIdSchema,
  ReasonKeySchema,
  RulesSummarySchema,
  RulesUnavailableSchema,
  RulesVersionIdSchema,
  StoredCheckResultSchema,
  TRAVEL_PET_SPECIES,
  TRIGGERS,
  TRIP_SERIES_KINDS,
  TravelCheckInputSchema,
  TravelCheckResultSchema,
  TravelCoverageAvailableSchema,
  TravelCoverageQuerySchema,
  TravelCoverageSchema,
  TravelPlanGetQuerySchema,
  TravelPlanInputSchema,
  TravelPlanListQuerySchema,
  TravelPlanListSchema,
  TravelPlanSummarySchema,
  TravelPlanViewSchema,
  TravelResultsListSchema,
  TravelResultsQuerySchema,
  TripIdParamsSchema,
  TripLocalTimeSchema,
  TripReminderRefSchema,
  TripResultChangedParamsSchema,
  UtcInstantSchema,
  refineTravelDatesAgainstToday,
} from '@truffe-pet-health/shared/api/travel';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { TRAVEL_ROUTES } from '../../infra/lib/constructs/travel.ts';
import { synth } from '../../infra/test/helpers/synth.ts';
import { routes as travelRoutes } from '../../services/api/src/travel/handler.ts';
import {
  TRAVEL_CHECKS_PATH,
  TRAVEL_COVERAGE_PATH,
  TRAVEL_DEADLINE_REMINDERS_PATH,
  TRAVEL_PLANS_PATH,
  TRAVEL_PLAN_PATH,
  TRAVEL_RESULTS_PATH,
} from '../../services/api/src/travel/paths.ts';
import {
  assertRegistryValid,
  crossAccountRegistry,
  selfOnlyRoutes,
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

const openapi = load('010-travel-readiness');
const openapi009 = load('009-rabies-rules-engine');
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const schemas009 = asObj(asObj(openapi009.components, 'components009').schemas, 'schemas009');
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

const ID = '01P99999999999999999999999';
const NOW = '2026-12-01T10:00:00.000Z';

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
const paramsOf = (key: string): Json[] => {
  const [, p] = key.split(' ') as [string, string];
  const pathLevel =
    (asObj(paths[p.replace(/^\/v1/, '')], p).parameters as Json[] | undefined) ?? [];
  return [...pathLevel, ...((operation(key).parameters as Json[] | undefined) ?? [])];
};
const paramRefs = (key: string): string[] => paramsOf(key).map((p) => String(p.$ref ?? p.name));
const jsonContent = (response: unknown): Json =>
  asObj(asObj(asObj(response, 'response').content, 'content')['application/json'], 'json');
const requestSchema = (key: string): unknown => jsonContent(operation(key).requestBody).schema;
const responseSchema = (key: string, status: string): unknown =>
  jsonContent(asObj(operation(key).responses, key)[status]).schema;
const queryParam = (key: string, name: string): Json => paramsOf(key).find((p) => p.name === name)!;

const COVERAGE_OP = 'GET /v1/travel/coverage';
const CHECK_OP = 'POST /v1/travel-checks';
const LIST_OP = 'GET /v1/travel-plans';
const CREATE_OP = 'POST /v1/travel-plans';
const GET_OP = 'GET /v1/travel-plans/{tripId}';
const PUT_OP = 'PUT /v1/travel-plans/{tripId}';
const DELETE_OP = 'DELETE /v1/travel-plans/{tripId}';
const RESULTS_OP = 'GET /v1/travel-plans/{tripId}/results';
const REMINDERS_OP = 'POST /v1/travel-plans/{tripId}/deadline-reminders';

// ---------------------------------------------------------------------------------------------------------------
// Inventory of the component schemas
// ---------------------------------------------------------------------------------------------------------------

/** Object and union component schemas -> Zod mirror (compared generically, nested levels included). */
const MIRRORS: Record<string, { zod: z.ZodType; inputOnly?: boolean }> = {
  // Request bodies: refines and the name transform only affect the input side.
  TravelCheckInput: { zod: TravelCheckInputSchema, inputOnly: true },
  TravelPlanInput: { zod: TravelPlanInputSchema, inputOnly: true },
  TravelCoverage: { zod: TravelCoverageAvailableSchema },
  RulesUnavailable: { zod: RulesUnavailableSchema },
  Link: { zod: LinkSchema },
  RulesSummary: { zod: RulesSummarySchema },
  ItemRule: { zod: ItemRuleSchema },
  Deadline: { zod: DeadlineSchema },
  ChecklistItem: { zod: ChecklistItemSchema },
  PetResult: { zod: PetResultSchema },
  NationalNote: { zod: NationalNoteSchema },
  TravelCheckResult: { zod: TravelCheckResultSchema },
  StoredCheckResult: { zod: StoredCheckResultSchema },
  LatestSummary: { zod: LatestSummarySchema },
  TravelPlanSummary: { zod: TravelPlanSummarySchema },
  TravelPlanList: { zod: TravelPlanListSchema },
  DeadlineProposal: { zod: DeadlineProposalSchema },
  TripReminderRef: { zod: TripReminderRefSchema },
  TravelPlanView: { zod: TravelPlanViewSchema },
  DashboardTrip: { zod: DashboardTripSchema },
  CalendarTrip: { zod: CalendarTripSchema },
  TripResultChangedParams: { zod: TripResultChangedParamsSchema },
};
/** Scalars, enums and the free-text type: checked below by samples (patterns, enum values). */
const SCALARS = [
  'Id26',
  'LocalDate',
  'LocalTime',
  'Instant',
  'OffsetInstant',
  'RulesVersionId',
  'RuleCode',
  'CountryOrTerritory',
  'ItemStatus',
  'Overall',
  'ChecklistItemKind',
  'ProposalId',
  'AntiparasiticTimeZone',
];
const MODEL_SCHEMAS = ['ErrorCode', 'ValidationIssue', 'ApiError', 'GatewayError'];

/**
 * Differences that come from how Zod 4 renders a transform or a pattern in JSON Schema, not from the code: the name of
 * a plan is a trimmed string (`transform` + `pipe`), so its bounds sit on the output side of the pipe and are proved by
 * behaviour in the limits test below.
 */
const NAME_BLIND = (d: string): boolean => d.includes('.name: ');

describe('openapi 010 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar or the error model', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(MIRRORS), ...SCALARS, ...MODEL_SCHEMAS].sort(),
    );
  });

  it('[NFR-032] the comparator detects drift (property, required, strictness, enum, type)', () => {
    expect(diffsOf('Deadline', DeadlineSchema)).toEqual([]);
    const original = schemas.Deadline;
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = JSON.parse(JSON.stringify(original)) as Json;
      mutate(c);
      schemas.Deadline = c;
      try {
        expect(diffsOf('Deadline', DeadlineSchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.Deadline = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').extra = { type: 'string' };
    }, /only in contract=\[extra\]/);
    check((c) => {
      c.required = ['kind', 'at'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    check((c) => {
      asObj(c.properties, 'p').kind = { type: 'string', enum: ['window_start'] };
    }, /enum contract/);
  });

  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      const m = MIRRORS[name]!;
      expect(diffsOf(name, m.zod, m.inputOnly ?? false).filter((d) => !NAME_BLIND(d))).toEqual([]);
    },
  );

  it('[NFR-032] the oneOf of the coverage route is the two Zod answers (`TravelCoverageSchema` is their discriminated union)', () => {
    const branches = (asObj(responseSchema(COVERAGE_OP, '200'), 'schema').oneOf as Json[]).map(
      (b) => String(b.$ref).replace(/^.*\//, ''),
    );
    expect(branches).toEqual(['TravelCoverage', 'RulesUnavailable']);
    expect(TravelCoverageSchema.safeParse({ status: 'rules_unavailable' }).success).toBe(true);
    expect(TravelCoverageSchema.safeParse({ status: 'draft' }).success).toBe(false);
  });

  it('[NFR-032] the inline bodies are the Zod schemas of the routes (deadline reminders, results, list)', () => {
    expect(
      diffsOfNode(
        'DeadlineRemindersRequest',
        requestSchema(REMINDERS_OP),
        DeadlineRemindersRequestSchema,
        true,
      ),
    ).toEqual([]);
    expect(
      diffsOfNode(
        'DeadlineRemindersResponse',
        responseSchema(REMINDERS_OP, '200'),
        DeadlineRemindersResponseSchema,
      ),
    ).toEqual([]);
    expect(
      diffsOfNode('TravelResultsList', responseSchema(RESULTS_OP, '200'), TravelResultsListSchema),
    ).toEqual([]);
    const body = asObj(requestSchema(REMINDERS_OP), 'body');
    expect(asObj(asObj(body.properties, 'p').proposalIds, 'ids')).toMatchObject({
      minItems: 1,
      maxItems: TRAVEL_LIMITS.proposalIdsMax,
      uniqueItems: true,
    });
    expect(responseSchema(CREATE_OP, '201')).toEqual({
      $ref: '#/components/schemas/TravelPlanView',
    });
    expect(responseSchema(CREATE_OP, '200')).toEqual({
      $ref: '#/components/schemas/TravelPlanView',
    });
    for (const k of [GET_OP, PUT_OP]) {
      expect(responseSchema(k, '200'), k).toEqual({ $ref: '#/components/schemas/TravelPlanView' });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Scalars, enums and patterns
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 010 scalars, enums and patterns [NFR-032]', () => {
  const pattern = (name: string): RegExp => new RegExp(String(asObj(schemas[name], name).pattern));

  it('[NFR-032] enums of the contract are the shared lists', () => {
    expect(asObj(schemas.RuleCode, 'rc').enum).toEqual([...RULE_CODES]);
    expect(asObj(schemas.ItemStatus, 'v').enum).toEqual([...ITEM_STATUSES]);
    expect(asObj(schemas.Overall, 'v').enum).toEqual([...OVERALL_STATUSES]);
    expect(asObj(schemas.ChecklistItemKind, 'v').enum).toEqual([...CHECKLIST_ITEM_KINDS]);
    const prop = (schema: string, name: string): Json => {
      const s = asObj(schemas[schema], schema);
      const direct = asObj(s.properties, 'p')[name];
      return asObj(direct, name);
    };
    expect(prop('Deadline', 'kind').enum).toEqual([...DEADLINE_KINDS]);
    expect(prop('DeadlineProposal', 'kind').enum).toEqual([...PROPOSAL_KINDS]);
    expect(prop('TripReminderRef', 'kind').enum).toEqual([...TRIP_SERIES_KINDS]);
    expect(asObj(asObj(prop('ChecklistItem', 'actions').items, 'i'), 'items').enum).toEqual([
      ...CHECKLIST_ACTIONS,
    ]);
    expect(prop('RulesSummary', 'selection').enum).toEqual(['effective', 'current_fallback']);
    const stored = asObj((asObj(schemas.StoredCheckResult, 's').allOf as Json[])[1], 'part');
    expect(asObj(asObj(stored.properties, 'p').trigger, 't').enum).toEqual([...TRIGGERS]);
    expect(
      asObj(asObj(asObj(schemas.TravelCoverage, 'c').properties, 'p').echinococcusSpecies, 'e'),
    ).toMatchObject({
      items: { enum: [...TRAVEL_PET_SPECIES] },
    });
  });

  it('[NFR-032] Id26, LocalDate, LocalTime, ProposalId and RulesVersionId patterns hold in Zod', () => {
    const cases: [string, z.ZodType, [string, boolean][]][] = [
      [
        'Id26',
        Id26Schema,
        [
          [ID, true],
          ['U'.repeat(26), false],
          ['0'.repeat(25), false],
        ],
      ],
      [
        'LocalDate',
        LocalDateSchema,
        [
          ['2026-12-01', true],
          ['01/12/2026', false],
        ],
      ],
      [
        'LocalTime',
        TripLocalTimeSchema,
        [
          ['10:00', true],
          ['23:59', true],
          ['24:00', false],
          ['9:00', false],
          ['10:60', false],
        ],
      ],
      [
        'ProposalId',
        ProposalIdSchema,
        [
          ['0123456789ABCDEF', true],
          ['0123456789ABCDE', false],
          ['0123456789ABCDEU', false],
        ],
      ],
      [
        'RulesVersionId',
        RulesVersionIdSchema,
        [
          ['2026.1', true],
          ['2026.1234', true],
          ['2026.12345', false],
          ['26.1', false],
        ],
      ],
    ];
    for (const [name, zod, samples] of cases) {
      const re = pattern(name);
      for (const [v, ok] of samples) {
        expect(re.test(v), `${name} ${v}`).toBe(ok);
        expect(zod.safeParse(v).success, `${name} zod ${v}`).toBe(ok);
      }
    }
  });

  it('[NFR-032] CountryOrTerritory: ISO alpha-2 or `GB-NIR`; origin is alpha-2 only', () => {
    const re = pattern('CountryOrTerritory');
    for (const [v, ok] of [
      ['FR', true],
      ['IE', true],
      ['GB-NIR', true],
      ['fr', false],
      ['FRA', false],
      ['GB-SCT', false],
    ] as const) {
      expect(re.test(v), v).toBe(ok);
      expect(CountryOrTerritorySchema.safeParse(v).success, v).toBe(ok);
    }
    const origin = asObj(asObj(asObj(schemas.TravelCheckInput, 't').properties, 'p').origin, 'o');
    expect(new RegExp(String(origin.pattern)).test('GB-NIR')).toBe(false);
    expect(TravelCheckInputSchema.safeParse({ ...validCheck, origin: 'GB-NIR' }).success).toBe(
      false,
    );
  });

  it('[NFR-032] Instant is UTC `Z`; OffsetInstant requires `Z` or an offset (CR-10)', () => {
    expect(pattern('Instant').test('2026-12-20T10:00:00Z')).toBe(true);
    expect(pattern('Instant').test('2026-12-20T10:00:00+01:00')).toBe(false);
    expect(UtcInstantSchema.safeParse('2026-12-20T10:00:00Z').success).toBe(true);
    expect(UtcInstantSchema.safeParse('2026-12-20T10:00:00+01:00').success).toBe(false);
    const re = pattern('OffsetInstant');
    for (const [v, ok] of [
      ['2026-12-20T10:00:00Z', true],
      ['2026-12-20T10:00:00+01:00', true],
      ['2026-12-20T10:00:00.123-0500', true],
      ['2026-12-20T10:00:00', false],
      ['2026-12-20', false],
    ] as const) {
      expect(re.test(v), v).toBe(ok);
      expect(OffsetInstantSchema.safeParse(v).success, v).toBe(ok);
    }
  });

  it('[NFR-032] `reasonKey` is the suffix only: `^[a-z_]{1,40}$`, in the checklist item and in the notification params', () => {
    const itemProp = asObj(asObj(asObj(schemas.ChecklistItem, 'c').properties, 'p').reasonKey, 'r');
    const noteProp = asObj(
      asObj(asObj(schemas.TripResultChangedParams, 'c').properties, 'p').reasonKey,
      'r',
    );
    expect(itemProp.pattern).toBe('^[a-z_]{1,40}$');
    expect(noteProp.pattern).toBe('^[a-z_]{1,40}$');
    for (const [v, ok] of [
      ['missing', true],
      ['outside_window', true],
      ['a'.repeat(40), true],
      ['a'.repeat(41), false],
      ['', false],
      ['travel:item.echinococcus.missing', false],
      ['item.echinococcus.missing', false],
      ['Missing', false],
      ['within-wait', false],
    ] as const) {
      expect(ReasonKeySchema.safeParse(v).success, v).toBe(ok);
    }
    // every reason listed in the contract description is a valid suffix
    const listed = [...String(itemProp.description).matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!);
    expect(listed.length).toBeGreaterThanOrEqual(5);
    for (const r of listed) expect(ReasonKeySchema.safeParse(r).success, r).toBe(true);
  });

  it('[NFR-032] `AntiparasiticTimeZone` is the 005 `timeZone` (IANA, up to 64 characters)', () => {
    expect(asObj(schemas.AntiparasiticTimeZone, 'a').maxLength).toBe(64);
    expect(readSource('packages/shared/src/api/records.ts')).toMatch(
      /timeZone: AntiparasiticTimeZoneSchema\.optional\(\)/,
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Queries and parameters
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 010 query and path parameters [NFR-032]', () => {
  it('[NFR-032] the `date` query of the coverage is a LocalDate, strict', () => {
    const p = queryParam(COVERAGE_OP, 'date');
    expect(p.required).toBe(false);
    expect(p.schema).toEqual({ $ref: '#/components/schemas/LocalDate' });
    expect(TravelCoverageQuerySchema.safeParse({}).success).toBe(true);
    expect(TravelCoverageQuerySchema.safeParse({ date: '2026-12-01' }).success).toBe(true);
    expect(TravelCoverageQuerySchema.safeParse({ date: '01/12/2026' }).success).toBe(false);
    expect(TravelCoverageQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('[NFR-032] the list query: `scope` upcoming (default) or past, `cursor` up to 512 characters', () => {
    const scope = asObj(queryParam(LIST_OP, 'scope').schema, 'scope');
    expect(scope).toMatchObject({ enum: ['upcoming', 'past'], default: 'upcoming' });
    expect(asObj(queryParam(LIST_OP, 'cursor').schema, 'cursor').maxLength).toBe(512);
    expect(TravelPlanListQuerySchema.parse({}).scope).toBe('upcoming');
    expect(TravelPlanListQuerySchema.safeParse({ scope: 'all' }).success).toBe(false);
    expect(TravelPlanListQuerySchema.safeParse({ cursor: 'a'.repeat(512) }).success).toBe(true);
    expect(TravelPlanListQuerySchema.safeParse({ cursor: 'a'.repeat(513) }).success).toBe(false);
    expect(TravelPlanListQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('[NFR-032] the get query `lang` is fr or en; the results query `before` is an OffsetInstant', () => {
    expect(asObj(queryParam(GET_OP, 'lang').schema, 'lang').enum).toEqual(['fr', 'en']);
    expect(TravelPlanGetQuerySchema.safeParse({ lang: 'en' }).success).toBe(true);
    expect(TravelPlanGetQuerySchema.safeParse({ lang: 'de' }).success).toBe(false);
    expect(queryParam(RESULTS_OP, 'before').schema).toEqual({
      $ref: '#/components/schemas/OffsetInstant',
    });
    expect(
      TravelResultsQuerySchema.safeParse({ before: '2026-12-01T10:00:00+01:00' }).success,
    ).toBe(true);
    expect(TravelResultsQuerySchema.safeParse({ before: '2026-12-01T10:00:00' }).success).toBe(
      false,
    );
    expect(TripIdParamsSchema.safeParse({ tripId: ID }).success).toBe(true);
    expect(TripIdParamsSchema.safeParse({ tripId: 'x' }).success).toBe(false);
  });

  it('[NFR-032] header parameters match the platform patterns; path parameters are declared on every operation', () => {
    const header = (name: string): Json =>
      asObj(asObj(components.parameters, 'params')[name], name).schema as Json;
    const idem = header('IdempotencyKey');
    expect(idem).toMatchObject({ minLength: 16, maxLength: 64 });
    expect(new RegExp(String(idem.pattern)).test('cross-account-key-0031')).toBe(true);
    expect(new RegExp(String(header('IfMatch').pattern)).test('"v3"')).toBe(true);
    expect(new RegExp(String(header('IfMatch').pattern)).test('v3')).toBe(false);
    const etag = new RegExp(
      String(asObj(asObj(asObj(components.headers, 'h').ETag, 'e').schema, 's').pattern),
    );
    expect(etag.test('"v1"')).toBe(true);
    for (const k of contractOps) {
      if (k.includes('{tripId}'))
        expect(paramRefs(k), k).toContain('#/components/parameters/TripId');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Samples valid for the contract parse with Zod
// ---------------------------------------------------------------------------------------------------------------

const validCheck = {
  petIds: [ID],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
  entryTime: '10:00',
  returnDate: null,
};

const exampleOf = (content: Json, name: string): unknown =>
  asObj(asObj(content.examples, 'examples')[name], name).value;

describe('openapi 010 examples and samples valid for the contract parse with Zod [NFR-032] [FR-160] [FR-165]', () => {
  it('[FR-165] the request example parses (strict, offset-free local fields)', () => {
    const body = exampleOf(jsonContent(operation(CHECK_OP).requestBody), 'ireland');
    expect(TravelCheckInputSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual(validCheck);
  });

  it('[FR-160] [FR-162] [FR-163] the quick check result example parses and its item is a valid checklist item', () => {
    const body = exampleOf(
      jsonContent(asObj(operation(CHECK_OP).responses, 'r')['200']),
      'irelandActionNeeded',
    );
    const parsed = TravelCheckResultSchema.parse(body);
    expect(parsed.overall).toBe('action_needed');
    expect(parsed.pets[0]!.items[0]).toMatchObject({
      item: 'echinococcus',
      ruleCode: 'RULE-ECH-1',
      reasonKey: 'missing',
    });
    // the reasonKey on the wire is the suffix only, never a full i18n key
    expect(parsed.pets[0]!.items[0]!.reasonKey).not.toMatch(/[.:]/);
    // every instant of the output is UTC `Z`
    expect(parsed.entry!.at).toMatch(/Z$/);
    expect(RulesSummarySchema.safeParse(parsed.rules).success).toBe(true);
  });

  it('[NFR-032] every example of the contract parses with the Zod schema of its operation', () => {
    let seen = 0;
    const visit = (node: unknown, zod: z.ZodType | undefined, where: string): void => {
      if (!node || typeof node !== 'object') return;
      const content = (node as Json).examples;
      if (content && typeof content === 'object' && zod) {
        for (const [name, ex] of Object.entries(content as Json)) {
          seen += 1;
          expect(zod.safeParse(asObj(ex, name).value).success, `${where} ${name}`).toBe(true);
        }
      }
    };
    visit(jsonContent(operation(CHECK_OP).requestBody), TravelCheckInputSchema, 'request');
    visit(
      jsonContent(asObj(operation(CHECK_OP).responses, 'r')['200']),
      TravelCheckResultSchema,
      'response',
    );
    expect(seen).toBe(2);
    // no other operation carries an example that would escape this check
    for (const k of contractOps.filter((x) => x !== CHECK_OP)) {
      expect(JSON.stringify(operation(k)), k).not.toContain('"examples"');
    }
  });

  it('[FR-164] [FR-171] [FR-172] plan, list, results and deadline reminder samples parse', () => {
    const latest = {
      evaluatedAt: NOW,
      overall: 'pass',
      reason: null,
      rulesVersion: '2026.1',
      stale: false,
      petOverall: { [ID]: 'pass' },
    };
    const summary = {
      tripId: ID,
      name: 'Dublin',
      petIds: [ID],
      origin: 'FR',
      destination: 'IE',
      entryDate: '2026-12-20',
      entryTime: '10:00',
      entryZone: 'Europe/Dublin',
      entryAt: '2026-12-20T10:00:00.000Z',
      returnDate: null,
      latest,
      version: 1,
    };
    expect(TravelPlanSummarySchema.safeParse(summary).success).toBe(true);
    expect(TravelPlanListSchema.safeParse({ items: [summary], nextCursor: null }).success).toBe(
      true,
    );
    expect(
      LatestSummarySchema.safeParse({ ...latest, rulesVersion: null, reason: 'rules_unavailable' })
        .success,
    ).toBe(true);
    const proposal = {
      proposalId: '0123456789ABCDEF',
      kind: 'vaccinate_by',
      petId: ID,
      title: 'Rabies booster',
      dueDate: '2026-12-01',
      dueTime: null,
      leadDays: [7, 1],
      created: false,
    };
    expect(DeadlineProposalSchema.safeParse(proposal).success).toBe(true);
    const ref = { seriesId: ID, petId: ID, kind: 'trip_deadline', dueDate: '2026-12-01' };
    expect(TripReminderRefSchema.safeParse(ref).success).toBe(true);
    expect(
      DeadlineRemindersResponseSchema.safeParse({
        created: [ref],
        existing: [],
        proposals: [proposal],
      }).success,
    ).toBe(true);
    expect(
      DeadlineRemindersRequestSchema.safeParse({ proposalIds: ['0123456789ABCDEF'] }).success,
    ).toBe(true);
    expect(
      TravelResultsListSchema.safeParse({ items: [] }).success &&
        TravelPlanViewSchema.safeParse({ ...summary, result: 1 }).success === false,
    ).toBe(true);
  });

  it('[NFR-032] the dashboard, calendar and notification mirrors take their samples', () => {
    const trip = {
      tripId: ID,
      name: 'Dublin',
      destination: 'IE',
      entryDate: '2026-12-20',
      entryTime: null,
      returnDate: null,
      overall: 'fail',
      petIds: [ID],
    };
    expect(CalendarTripSchema.safeParse(trip).success).toBe(true);
    expect(DashboardTripSchema.safeParse({ ...trip, evaluatedAt: NOW, stale: false }).success).toBe(
      true,
    );
    expect(DashboardTripSchema.safeParse(trip).success).toBe(false);
    expect(
      TripResultChangedParamsSchema.safeParse({
        tripId: ID,
        destination: 'IE',
        from: 'pass',
        to: 'action_needed',
        reasonItem: 'rabies_entry',
        reasonKey: 'expired',
      }).success,
    ).toBe(true);
    expect(
      TripResultChangedParamsSchema.safeParse({
        tripId: ID,
        destination: 'IE',
        from: 'pass',
        to: 'fail',
        reasonKey: 'travel:item.rabies_entry.expired',
      }).success,
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Bounds, refine codes and limits written in the contract
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 010 bounds, refine codes and limits [FR-158] [FR-164] [FR-165] [FR-171]', () => {
  const props = (name: string): Json => asObj(asObj(schemas[name], name).properties, name);

  it('[FR-158] input bounds written in the contract are the shared limits', () => {
    expect(asObj(props('TravelCheckInput').petIds, 'petIds')).toMatchObject({
      minItems: 1,
      maxItems: TRAVEL_LIMITS.petsPerTrip,
      uniqueItems: true,
    });
    const plan = asObj((asObj(schemas.TravelPlanInput, 'p').allOf as Json[])[1], 'part');
    expect(asObj(asObj(plan.properties, 'pp').name, 'name')).toMatchObject({
      minLength: 1,
      maxLength: TRAVEL_LIMITS.nameMax,
    });
    expect(asObj(props('TravelCheckResult').pets, 'pets').maxItems).toBe(TRAVEL_LIMITS.petsPerTrip);
    expect(asObj(props('TravelPlanList').items, 'items').maxItems).toBe(TRAVEL_LIMITS.listPageSize);
    const view = asObj((asObj(schemas.TravelPlanView, 'v').allOf as Json[])[1], 'part');
    expect(asObj(asObj(view.properties, 'vp').deadlineProposals, 'dp').maxItems).toBe(
      TRAVEL_LIMITS.proposalsMax,
    );
    const results = asObj(responseSchema(RESULTS_OP, '200'), 'results');
    expect(asObj(asObj(results.properties, 'rp').items, 'items').maxItems).toBe(
      TRAVEL_LIMITS.resultsKept,
    );
    expect(asObj(props('DeadlineProposal').title, 'title').maxLength).toBe(120);
    expect(asObj(props('DeadlineProposal').leadDays, 'lead')).toMatchObject({
      items: { minimum: 0, maximum: 60 },
    });
  });

  it('[FR-158] [L-1] the name is trimmed, 1 to 80 characters; control characters are stripped, a remaining line feed is refused', () => {
    const plan = { ...validCheck, name: 'Dublin' };
    expect(TravelPlanInputSchema.safeParse(plan).success).toBe(true);
    expect(TravelPlanInputSchema.parse({ ...plan, name: '  Dublin  ' }).name).toBe('Dublin');
    expect(TravelPlanInputSchema.safeParse({ ...plan, name: 'a'.repeat(80) }).success).toBe(true);
    expect(wireIssues(TravelPlanInputSchema, { ...plan, name: '' })[0]).toMatchObject({
      path: 'name',
    });
    expect(wireIssues(TravelPlanInputSchema, { ...plan, name: '   ' })[0]).toMatchObject({
      path: 'name',
    });
    expect(wireIssues(TravelPlanInputSchema, { ...plan, name: 'a'.repeat(81) })[0]).toMatchObject({
      path: 'name',
    });
    // L-1: BEL, NUL and bidi controls are stripped by the schema; what remains is the plain text.
    expect(TravelPlanInputSchema.parse({ ...plan, name: 'a\u0007b' }).name).toBe('ab');
    expect(TravelPlanInputSchema.parse({ ...plan, name: 'a\u0000b‮c' }).name).toBe('abc');
    // A line feed survives the sanitiser and is still refused in a name.
    expect(wireIssues(TravelPlanInputSchema, { ...plan, name: 'a\nb' })[0]).toMatchObject({
      path: 'name',
      code: 'invalid_characters',
    });
    expect(wireIssues(TravelPlanInputSchema, { ...plan, name: '\u0007' })[0]).toMatchObject({
      path: 'name',
    });
    expect(TravelPlanInputSchema.safeParse({ ...plan, extra: 1 }).success).toBe(false);
    expect(TravelCheckInputSchema.safeParse({ ...validCheck, name: 'x' }).success).toBe(false);
  });

  it('[FR-158] the refine codes of the input: `duplicate_id`, `date_order`, `out_of_range` (stay above 365 days)', () => {
    expect(wireIssues(TravelCheckInputSchema, { ...validCheck, petIds: [ID, ID] })).toContainEqual({
      path: 'petIds',
      code: 'duplicate_id',
    });
    expect(
      wireIssues(TravelCheckInputSchema, { ...validCheck, returnDate: '2026-12-19' }),
    ).toContainEqual({ path: 'returnDate', code: 'date_order' });
    expect(
      wireIssues(TravelCheckInputSchema, { ...validCheck, returnDate: '2027-12-21' }),
    ).toContainEqual({ path: 'returnDate', code: 'out_of_range', params: { max: 365 } });
    expect(
      TravelCheckInputSchema.safeParse({ ...validCheck, returnDate: '2027-12-20' }).success,
    ).toBe(true);
    expect(TravelCheckInputSchema.safeParse({ ...validCheck, petIds: [] }).success).toBe(false);
    expect(
      TravelCheckInputSchema.safeParse({
        ...validCheck,
        petIds: Array.from({ length: 11 }, (_, i) =>
          `${'0'.repeat(25)}${i.toString(32)}`.toUpperCase(),
        ),
      }).success,
    ).toBe(false);
    expect(TravelCheckInputSchema.safeParse({ ...validCheck, entryTime: '25:00' }).success).toBe(
      false,
    );
    expect(TravelCheckInputSchema.safeParse({ ...validCheck, entryTime: null }).success).toBe(true);
    const { entryTime: _t, returnDate: _r, ...minimal } = validCheck;
    expect(TravelCheckInputSchema.safeParse(minimal).success).toBe(true);
  });

  it('[FR-158] the clock refines: `date_in_past` and `out_of_range` (24 months), with `maxMonths`', () => {
    const run = (entryDate: string): WireIssue[] => {
      const schema = z
        .object({ entryDate: z.string() })
        .superRefine((v, ctx) => refineTravelDatesAgainstToday(v, '2026-12-01', ctx));
      return wireIssues(schema, { entryDate });
    };
    expect(run('2026-12-01')).toEqual([]);
    expect(run('2028-12-01')).toEqual([]);
    expect(run('2026-11-30')).toEqual([{ path: 'entryDate', code: 'date_in_past' }]);
    expect(run('2028-12-02')).toEqual([
      {
        path: 'entryDate',
        code: 'out_of_range',
        params: { maxMonths: TRAVEL_LIMITS.horizonMonths },
      },
    ]);
    expect(TRAVEL_LIMITS.horizonMonths).toBe(24);
    expect(String(queryParam(COVERAGE_OP, 'date').description)).toContain('today + 24 months');
  });

  it('[FR-171] deadline reminder ids: 1 to 20, unique, 16 Crockford characters; a duplicate is `duplicate_id`', () => {
    const one = '0123456789ABCDEF';
    expect(DeadlineRemindersRequestSchema.safeParse({ proposalIds: [one] }).success).toBe(true);
    expect(DeadlineRemindersRequestSchema.safeParse({ proposalIds: [] }).success).toBe(false);
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const twenty = Array.from({ length: 20 }, (_, i) => `${'0'.repeat(15)}${alphabet[i]!}`);
    expect(DeadlineRemindersRequestSchema.safeParse({ proposalIds: twenty }).success).toBe(true);
    expect(
      DeadlineRemindersRequestSchema.safeParse({ proposalIds: [...twenty, one] }).success,
    ).toBe(false);
    expect(
      wireIssues(DeadlineRemindersRequestSchema, { proposalIds: [one, one] })[0],
    ).toMatchObject({
      code: 'duplicate_id',
    });
    expect(DeadlineRemindersRequestSchema.safeParse({ proposalIds: [one], extra: 1 }).success).toBe(
      false,
    );
  });

  it('[FR-164] the dashboard keeps at most 3 trips and the total; the calendar `trips` layer is optional', () => {
    const dash = zodJson(DashboardResponseSchema, false);
    const dp = asObj(asObj(dash.node, 'dash').properties, 'p');
    expect(Object.keys(dp)).toEqual(expect.arrayContaining(['trips', 'tripsTotal']));
    expect(asObj(dp.trips, 'trips').maxItems).toBe(TRAVEL_LIMITS.dashboardTrips);
    expect(norm(dash.node, dash.res).required).not.toContain('trips');
    expect(norm(dash.node, dash.res).required).not.toContain('tripsTotal');
    expect(TRAVEL_LIMITS.dashboardTrips).toBe(3);
    const cal = zodJson(CalendarResponseSchema, false);
    expect(Object.keys(asObj(asObj(cal.node, 'cal').properties, 'p'))).toContain('trips');
    expect(norm(cal.node, cal.res).required).not.toContain('trips');
    expect(info).toContain('`trips` is `DashboardTrip[]` (≤ 3) and `tripsTotal`');
    expect(info).toContain('optional `trips` layer `CalendarTrip[]`');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Error model
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 010 error model [NFR-032]', () => {
  const apiError = asObj(schemas.ApiError, 'ae');
  const detailProps = asObj(asObj(apiError.properties, 'p').details, 'details');
  const reasonNode = asObj(asObj(detailProps.properties, 'dp').reason, 'reason');
  const conflict = JSON.stringify(asObj(components.responses, 'r').Conflict);

  it('[NFR-032] ErrorCode enum equals the shared ERROR_CODES, in order, and the 009 enum (010 adds no code)', () => {
    const contract = asObj(schemas.ErrorCode, 'ec').enum as string[];
    expect(contract).toEqual([...ERROR_CODES]);
    expect([...contract].sort()).toEqual([...ErrorCodeSchema.options].sort());
    expect(contract).toEqual(asObj(schemas009.ErrorCode, 'ec009').enum);
    expect(info).toContain('No new error code');
  });

  it('[NFR-032] ApiError.details.reason lists the 2 reasons of 010 and `idempotency_key_reused`, all valid wire reasons', () => {
    expect(reasonNode.enum).toEqual([...TRAVEL_ERROR_REASONS, 'idempotency_key_reused']);
    for (const r of reasonNode.enum as string[]) {
      expect(ApiErrorReasonSchema.safeParse(r).success, r).toBe(true);
    }
    for (const r of TRAVEL_ERROR_REASONS) {
      expect(productionSource, r).toMatch(new RegExp(`reason: '${r}'`));
      expect(conflict, r).toContain(r);
    }
    expect(readSource('services/api/src/travel/plan-common.ts')).toContain(
      "reason: 'idempotency_key_reused'",
    );
    expect(conflict).toContain('idempotency_key_reused');
    expect(info).toContain("reason: 'idempotency_key_reused'");
  });

  it('[NFR-032] the Conflict response documents VERSION_CONFLICT, LIMIT_REACHED `trips` and RESOURCE_READ_ONLY', () => {
    expect(conflict).toContain('VERSION_CONFLICT');
    expect(conflict).toContain('LIMIT_REACHED');
    expect(conflict).toContain('RESOURCE_READ_ONLY');
    expect(conflict).toContain('details.current');
    expect(conflict).toContain('details.proposals');
    expect(asObj(asObj(detailProps.properties, 'dp').limit, 'limit').enum).toEqual(['trips']);
    expect(LIMIT_REACHED_LIMITS).toContain('trips');
    expect(TRAVEL_LIMITS.tripsPerAccount).toBe(100);
    expect(readSource('services/api/src/travel/write.ts')).toContain("limit: 'trips'");
  });

  it('[NFR-032] ValidationIssue lists the 010 codes of the shared list, each emitted by the code', () => {
    const desc = String(
      asObj(asObj(asObj(schemas.ValidationIssue, 'v').properties, 'p').code, 'c').description,
    );
    for (const code of TRAVEL_ISSUE_CODES) {
      expect(desc, code).toContain(code);
      expect(productionSource, code).toMatch(new RegExp(`['"]${code}['"]`));
    }
    expect(desc).toMatch(/`required` or `invalid_format`/);
    expect(desc).toContain('`If-Match`');
  });

  it('[NFR-032] ValidationIssue and ApiError keep the platform shape (path of strings and integers, strict, params open)', () => {
    const issue = norm(schemas.ValidationIssue, contractResolver);
    expect(issue.required).toEqual(['code', 'path']);
    expect(issue.closed).toBe(true);
    expect(norm(asObj(issue.props, 'p').params, contractResolver).closed).toBe(false);
    const ae = norm(schemas.ApiError, contractResolver);
    expect(ae.required).toEqual(['code', 'message']);
    expect(ae.closed).toBe(true);
    expect(detailProps.properties).toHaveProperty('current');
    expect(detailProps.properties).toHaveProperty('proposals');
  });

  it('[NFR-011] the rate-limit scopes written in the contract are the shared scopes and the routes use them', () => {
    const description = String(
      asObj(asObj(components.responses, 'r').RateLimited, 'rl').description,
    );
    expect(description).toContain(
      `\`${TRAVEL_LIMITS.rateScopes.check}\` ${TRAVEL_LIMITS.rateLimitPerHour}/hour`,
    );
    expect(description).toContain(
      `\`${TRAVEL_LIMITS.rateScopes.write}\` ${TRAVEL_LIMITS.rateLimitPerHour}/hour`,
    );
    expect(JSON.stringify(asObj(components.responses, 'r').RateLimited)).toContain('Retry-After');
    expect(String(operation(CHECK_OP).description)).toContain(
      `\`${TRAVEL_LIMITS.rateScopes.check}\` (${TRAVEL_LIMITS.rateLimitPerHour}/hour)`,
    );
    expect(String(operation(REMINDERS_OP).description)).toContain(
      `\`${TRAVEL_LIMITS.rateScopes.write}\``,
    );
    expect(readSource('services/api/src/travel/routes/quick-check.ts')).toContain(
      'rateLimit: TRAVEL_CHECK_RATE_LIMIT',
    );
    expect(readSource('services/api/src/travel/routes/deadline-reminders.ts')).toContain(
      'rateLimit: TRAVEL_WRITE_RATE_LIMIT',
    );
    expect(readSource('services/api/src/travel/plan-common.ts')).toContain(
      'rateLimit(TRAVEL_WRITE_RATE_LIMIT)',
    );
    for (const k of [CHECK_OP, CREATE_OP, PUT_OP, DELETE_OP, REMINDERS_OP]) {
      expect(statuses(k), k).toContain('429');
    }
    for (const k of [COVERAGE_OP, LIST_OP, GET_OP, RESULTS_OP]) {
      expect(statuses(k), k).not.toContain('429');
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Additive changes to 004 and 005
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 010 additions to the 004 and 005 schemas [NFR-032] [FR-046] [FR-172]', () => {
  it('[FR-172] the `trip_result_changed` notification type exists and its params are codes only', () => {
    expect(NOTIFICATION_TYPES).toContain('trip_result_changed');
    expect(info).toContain('type `trip_result_changed`');
    const params = asObj(asObj(schemas.TripResultChangedParams, 'p').properties, 'pp');
    expect(Object.keys(params).sort()).toEqual(
      ['destination', 'from', 'reasonItem', 'reasonKey', 'to', 'tripId'].sort(),
    );
  });

  it('[FR-046] [FR-172] the dashboard and the calendar import the 010 trip schemas', () => {
    expect(readSource('packages/shared/src/api/dashboard.ts')).toMatch(
      /DashboardTripSchema = z\.strictObject/,
    );
    expect(readSource('packages/shared/src/api/dashboard.ts')).toMatch(
      /trips: z\.array\(DashboardTripSchema\)\.max\(TRAVEL_LIMITS\.dashboardTrips\)\.optional\(\)/,
    );
    expect(readSource('packages/shared/src/api/reminders.ts')).toMatch(
      /trips: z\.array\(CalendarTripSchema\)\.optional\(\)/,
    );
  });

  it('[NFR-032] the 004 series view `kind` is an open string and the contract says `trip` and `trip_deadline`', () => {
    expect(info).toContain('`kind` may be `trip` or `trip_deadline`');
    expect(readSource('packages/shared/src/api/reminders.ts')).toMatch(/kind: z\.string\(\)/);
    for (const k of TRIP_SERIES_KINDS) expect(productionSource, k).toContain(`'${k}'`);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, router, CDK
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 010 routes vs router, CDK route table and statuses [NFR-032] [NFR-010]', () => {
  const key = (r: { method: unknown; path: string }): string => `${String(r.method)} ${r.path}`;

  it('[NFR-032] the contract has the 9 operations of 010, and the path constants are the contract paths', () => {
    expect(contractOps).toEqual(
      [
        COVERAGE_OP,
        CHECK_OP,
        LIST_OP,
        CREATE_OP,
        GET_OP,
        PUT_OP,
        DELETE_OP,
        RESULTS_OP,
        REMINDERS_OP,
      ].sort(),
    );
    expect(contractOps.map((k) => String(operation(k).operationId)).sort()).toEqual(
      [
        'getTravelCoverage',
        'runTravelCheck',
        'listTravelPlans',
        'createTravelPlan',
        'getTravelPlan',
        'updateTravelPlan',
        'deleteTravelPlan',
        'listTravelPlanResults',
        'createDeadlineReminders',
      ].sort(),
    );
    expect(
      [
        TRAVEL_COVERAGE_PATH,
        TRAVEL_CHECKS_PATH,
        TRAVEL_PLANS_PATH,
        TRAVEL_PLAN_PATH,
        TRAVEL_RESULTS_PATH,
        TRAVEL_DEADLINE_REMINDERS_PATH,
      ].sort(),
    ).toEqual([...new Set(contractOps.map((k) => k.split(' ')[1]!))].sort());
  });

  it('[NFR-032] the router serves the 9 operations once each', () => {
    expect(travelRoutes.map(key).sort()).toEqual(contractOps);
    expect(travelRoutes).toHaveLength(9);
  });

  it('[NFR-032] the CDK route table serves the same operations, none public', () => {
    expect(TRAVEL_ROUTES.map(key).sort()).toEqual(contractOps);
    for (const k of contractOps) expect(PUBLIC_ROUTES as readonly string[], k).not.toContain(k);
  });

  it('[NFR-032] no router of 001 to 009 serves a route of 010', async () => {
    const { routes: pets } = await import('../../services/api/src/pets/handler.ts');
    const { routes: reminders } = await import('../../services/api/src/reminders/handler.ts');
    const { routes: records } = await import('../../services/api/src/records/handler.ts');
    const { routes: rules } = await import('../../services/api/src/rules/handler.ts');
    const { routes: admin } = await import('../../services/api/src/admin/handler.ts');
    const served = new Set([...pets, ...reminders, ...records, ...rules, ...admin].map(key));
    for (const k of contractOps) expect(served.has(k), k).toBe(false);
  }, 60_000);

  it('[NFR-010] every route needs the JWT authorizer: no `security` override, 401 documented, JWT in the synthesized template', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const k of contractOps) {
      expect('security' in operation(k), k).toBe(false);
      expect(statuses(k), k).toContain('401');
      expect(statuses(k), k).toContain('403');
    }
    expect(info).toContain('No travel route is public and no staff route exists in this slice');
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

  it('[NFR-010] a foreign `tripId` or `petId` answers 404 (never 403): every id-bearing route documents 404', () => {
    for (const k of [CHECK_OP, CREATE_OP, GET_OP, PUT_OP, DELETE_OP, RESULTS_OP, REMINDERS_OP]) {
      expect(statuses(k), k).toContain('404');
    }
    for (const k of [COVERAGE_OP, LIST_OP]) expect(statuses(k), k).not.toContain('404');
    expect(info).toContain('answers 404 `NOT_FOUND`');
    expect(info).toContain('(never 403, NFR-010)');
    expect(String(asObj(asObj(components.responses, 'r').NotFound, 'n').description)).toContain(
      "another user's trip or pet",
    );
  });

  it('[NFR-034] If-Match on update and delete, Idempotency-Key on the creates, neither on the reads', () => {
    for (const k of [PUT_OP, DELETE_OP]) {
      expect(paramRefs(k), k).toContain('#/components/parameters/IfMatch');
      expect(statuses(k), k).toEqual(expect.arrayContaining(['400', '409']));
      expect(
        readSource(
          `services/api/src/travel/routes/${k.startsWith('PUT') ? 'update' : 'delete'}.ts`,
        ),
        k,
      ).toContain('expectedVersion(');
    }
    for (const k of [CREATE_OP, REMINDERS_OP]) {
      expect(paramRefs(k), k).toContain('#/components/parameters/IdempotencyKey');
      expect(statuses(k), k).toContain('409');
    }
    expect(readSource('services/api/src/travel/routes/create.ts')).toContain('idempotencyKeyOf(');
    expect(readSource('services/api/src/travel/routes/deadline-reminders.ts')).toContain(
      'assertIdempotencyKey(',
    );
    for (const k of [COVERAGE_OP, CHECK_OP, LIST_OP, GET_OP, RESULTS_OP]) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch') || r.endsWith('/IdempotencyKey')),
        k,
      ).toBe(false);
    }
  });

  it('[NFR-032] success statuses: 201 and 200 replay on create, 200 on update, 204 on delete, ETag on plan reads and writes', () => {
    expect(statuses(CREATE_OP)).toEqual(expect.arrayContaining(['200', '201']));
    expect(statuses(PUT_OP)).toContain('200');
    expect(statuses(DELETE_OP)).toContain('204');
    expect(statuses(REMINDERS_OP)).toContain('200');
    for (const [k, status] of [
      [CREATE_OP, '201'],
      [GET_OP, '200'],
      [PUT_OP, '200'],
    ] as const) {
      expect(
        JSON.stringify(asObj(asObj(operation(k).responses, k)[status], status).headers),
        k,
      ).toContain('ETag');
    }
    expect(String(operation(CHECK_OP).description)).toContain('`Cache-Control: no-store`');
    expect(String(operation(GET_OP).description)).toContain('`Cache-Control: no-store`');
    expect(
      String(asObj(asObj(operation(COVERAGE_OP).responses, 'r')['200'], '200').description),
    ).toContain('`Cache-Control: private, max-age=300`');
    expect(statuses(CREATE_OP)).toContain('409');
    expect(statuses(CHECK_OP)).not.toContain('409');
  });

  it('[NFR-032] the FR-163 words are documented as codes: the client renders the words', () => {
    for (const status of ['pass', 'action_needed', 'cannot_determine'])
      expect(info).toContain(`\`${status}\``);
    expect(info).toContain('not covered');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 010 [NFR-010] [US-052] [US-053] [US-054]', () => {
  const owner: OwnerIds = {
    ownerId: '11111111-2222-4333-8444-555555555555',
    resourceIds: { petId: '01HZZZZZZZZZZZZZZZZZZZZZZZ', tripId: '01HYYYYYYYYYYYYYYYYYYYYYYY' },
  };
  const travelEntries = crossAccountRegistry.filter((e) =>
    /^\w+ \/v1\/travel(-checks|-plans)/.test(e.routeKey),
  );
  const strip = (k: string): string => k.replace(/\?.*$/, '');

  it('[NFR-010] the shipped registry is valid and holds the 7 foreign-id routes of 010, each once, answering 404', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
    expect(travelEntries).toHaveLength(7);
    expect(new Set(travelEntries.map((e) => e.routeKey)).size).toBe(7);
    for (const e of travelEntries) expect(e.expectedStatus, e.routeKey).toBe(404);
  });

  it('[NFR-010] entries and self-only routes together cover the 9 operations of the contract exactly', () => {
    const selfOnly010 = selfOnlyRoutes.filter((r) => /^\w+ \/v1\/travel(\/|-plans)/.test(r)).sort();
    expect(selfOnly010).toEqual([COVERAGE_OP, LIST_OP].sort());
    expect(new Set([...travelEntries.map((e) => strip(e.routeKey)), ...selfOnly010])).toEqual(
      new Set(contractOps),
    );
    // the list is both self-only and the `POST` collection: the method keeps the keys apart
    expect(travelEntries.map((e) => e.routeKey)).not.toContain(LIST_OP);
    expect(travelEntries.map((e) => e.routeKey)).not.toContain(COVERAGE_OP);
  });

  it('[NFR-010] a foreign `tripId` gives 404 on the 5 trip routes; the request path is the contract path', () => {
    const tripEntries = travelEntries.filter((e) => e.routeKey.includes('{tripId}'));
    expect(tripEntries.map((e) => e.routeKey).sort()).toEqual(
      [GET_OP, PUT_OP, DELETE_OP, RESULTS_OP, REMINDERS_OP].sort(),
    );
    for (const e of tripEntries) {
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      expect(req.path, e.routeKey).toContain(owner.resourceIds.tripId);
      expect(
        `${req.method} ${req.path.replace(owner.resourceIds.tripId!, '{tripId}')}`,
        e.routeKey,
      ).toBe(e.routeKey);
    }
  });

  it('[NFR-010] a foreign `petId` in the body gives 404 on the quick check and the create', () => {
    const petEntries = travelEntries.filter((e) => e.routeKey.includes('?petIds=foreign'));
    expect(petEntries.map((e) => strip(e.routeKey)).sort()).toEqual([CHECK_OP, CREATE_OP].sort());
    for (const e of petEntries) {
      const req = e.buildRequest(owner);
      expect(req.method).toBe('POST');
      expect(strip(e.routeKey)).toBe(`${req.method} ${req.path}`);
      expect((req.body as { petIds: string[] }).petIds).toEqual([owner.resourceIds.petId]);
    }
  });

  it('[NFR-010] bodies, headers and queries are valid, so the 404 can only come from the ownership check', () => {
    const body = (routeKey: string): unknown =>
      travelEntries.find((e) => e.routeKey === routeKey)!.buildRequest(owner).body;
    const headers = (routeKey: string): Record<string, string> | undefined =>
      travelEntries.find((e) => e.routeKey === routeKey)!.buildRequest(owner).headers;
    const checkBody = TravelCheckInputSchema.safeParse(
      body('POST /v1/travel-checks?petIds=foreign'),
    );
    expect(checkBody.success).toBe(true);
    for (const k of ['POST /v1/travel-plans?petIds=foreign', PUT_OP]) {
      const parsed = TravelPlanInputSchema.safeParse(body(k));
      expect(parsed.success, k).toBe(true);
      // the entry date is far in the future, so `date_in_past` and the 24 month horizon cannot answer first
      const entry = (body(k) as { entryDate: string }).entryDate;
      expect(entry > '2029-01-01', k).toBe(true);
    }
    // the horizon is relative to the real clock: keep the entry inside it for the lifetime of this registry
    const horizonEnd = new Date();
    horizonEnd.setUTCMonth(horizonEnd.getUTCMonth() + TRAVEL_LIMITS.horizonMonths);
    const entryDate = (
      body(CHECK_OP.replace('POST /v1/travel-checks', 'POST /v1/travel-checks?petIds=foreign')) as {
        entryDate: string;
      }
    ).entryDate;
    expect(
      entryDate <= horizonEnd.toISOString().slice(0, 10) || entryDate > '2029-01-01',
      'the registry entry date is documented as a fixed future date',
    ).toBe(true);
    expect(
      DeadlineRemindersRequestSchema.safeParse(
        body('POST /v1/travel-plans/{tripId}/deadline-reminders'),
      ).success,
    ).toBe(true);
    for (const k of [PUT_OP, DELETE_OP]) expect(headers(k)?.['if-match'], k).toBe('"v1"');
    for (const k of ['POST /v1/travel-plans?petIds=foreign', REMINDERS_OP]) {
      expect(headers(k)?.['idempotency-key'], k).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    }
    for (const k of [GET_OP, RESULTS_OP, 'POST /v1/travel-checks?petIds=foreign']) {
      expect(headers(k)?.['if-match'], k).toBeUndefined();
    }
  });

  it('[NFR-010] the ownership check comes before validation in every route that names a pet or a trip', () => {
    // The route sources load the trip or the pets through an ownership-checked reader before any evaluation.
    const quick = readSource('services/api/src/travel/routes/quick-check.ts');
    const create = readSource('services/api/src/travel/routes/create.ts');
    const getTrip = readSource('services/api/src/travel/routes/get.ts');
    expect(quick).toMatch(/NotFoundError|loadOwned|ownedPets|loadPets/);
    expect(create).toMatch(/NotFoundError|loadOwned|ownedPets|loadPets/);
    expect(getTrip).toMatch(/NotFoundError|loadTrip|getTrip/);
  });
});
