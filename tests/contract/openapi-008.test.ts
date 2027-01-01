// Contract test OpenAPI <-> Zod <-> router for slice 008 [NFR-010] [NFR-032] [US-050] [US-067] [US-072] [FR-148]
// [FR-149] [FR-150] [FR-196] [FR-197] [FR-198] [FR-199] [FR-211] [FR-212].
// Parses specs/008-ai-governance-feedback/contracts/openapi.yaml and checks it against:
//   - the Zod mirrors of @truffe-pet-health/shared (api/ai-config.ts, api/feedback.ts, ImportAllowance of api/imports.ts),
//     compared GENERICALLY (property names, required keys, strictness, nullability, enums, bounds, union branches),
//     never against a hard-coded list;
//   - the additive changes to 007 and 002: the `LIMIT_REACHED` details (`ai_spend_cap`, `max`, `used`, `resetsOn`,
//     `resumesOn`), the issue codes `too_many_files` and `too_many_pages` with `params.max`, `AdminMe.capabilities`,
//     the quota of `GET /v1/admin/users/{userId}` and the unchanged error code list;
//   - the 8 operations against the Lambda routers (`api-imports`, `api-feedback`, `api-admin`), the CDK route tables, the
//     rate-limit scopes and the roles of `x-staff-roles` against the route options and the staff guard;
//   - every refine code, reason and limit written in the contract (each is emitted by the code);
//   - the cross-account registry (the report naming another user's import, the allowance, the 6 staff routes).
// Disagreements between the contract and the code are NOT allow-listed here; a real one is marked `it.fails` with a
// comment that names both sides.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AdminMeSchema,
  ERROR_CODES,
  ErrorCodeSchema,
  ImportAllowanceSchema,
  ImportCreateSchema,
  UserMetadataSchema,
} from '@truffe-pet-health/shared';
import {
  AI_CONFIG_BOUNDS,
  AI_CONFIG_DEFAULT_FILE_LIMITS,
  AI_CONFIG_DEFAULT_MODEL_SETTINGS,
  FileLimitsSchema,
  ModelIdSchema,
  ModelSettingsSchema,
} from '@truffe-pet-health/shared/ai/config';
import {
  AI_CONFIG_HISTORY_CHANGED_KEYS,
  AI_CONFIG_WARNINGS,
  AiConfigHistoryEntrySchema,
  AiConfigUpdateSchema,
  AiConfigViewSchema,
  AllowedModelViewSchema,
  ApprovalRecordSchema,
  createAiConfigUpdateSchema,
} from '@truffe-pet-health/shared/api/ai-config';
import {
  GOVERNANCE_ERROR_REASONS,
  GOVERNANCE_ISSUE_CODES,
  LIMIT_REACHED_LIMITS,
  LimitReachedDetailsSchema,
} from '@truffe-pet-health/shared/api/errors';
import {
  FeedbackCategorySchema,
  FeedbackContextSchema,
  FeedbackCreatedSchema,
  FeedbackCreateSchema,
  FeedbackDetailSchema,
  FeedbackListQuerySchema,
  FeedbackPageSchema,
  FeedbackPageUrlSchema,
  FeedbackParamsSchema,
  FeedbackSummarySchema,
  FeedbackTextSchema,
  PagePermissionSchema,
} from '@truffe-pet-health/shared/api/feedback';
import {
  ADMIN_AI_CONFIG_RATE_LIMIT,
  ADMIN_AI_CONFIG_RATE_SCOPE,
  FEEDBACK_CATEGORIES,
  FEEDBACK_LIMITS,
  FEEDBACK_RATE_LIMITS,
  FEEDBACK_RATE_SCOPES,
} from '@truffe-pet-health/shared/feedback/limits';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PUBLIC_ROUTES } from '../../infra/lib/constructs/api-routes.ts';
import { FEEDBACK_ROUTES } from '../../infra/lib/constructs/feedback.ts';
import { IMPORTS_ROUTES } from '../../infra/lib/constructs/imports.ts';
import { ADMIN_ROUTES } from '../../infra/lib/stacks/api-stack.ts';
import { aiConfigRouteOptions } from '../../services/api/src/admin/ai-config.ts';
import { routes as adminRoutes } from '../../services/api/src/admin/handler.ts';
import { routes as feedbackRoutes } from '../../services/api/src/feedback/handler.ts';
import { routes as importRoutes } from '../../services/api/src/imports/handler.ts';
import { assertAiNotPaused, quotaExceededError } from '../../services/api/src/imports/allowance.ts';
import { NotFoundError } from '../../services/api/src/platform/errors.ts';
import {
  clearStaffCache,
  staffGuard,
  type LiveStaff,
} from '../../services/api/src/platform/middleware/staff-guard.ts';
import {
  assertForeignReferencesValid,
  assertRegistryValid,
  crossAccountRegistry,
  foreignReferenceRegistry,
  listIsolationRegistry,
  selfOnlyRoutes,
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

const openapi = load('008-ai-governance-feedback');
const openapi007 = load('007-ai-import-review');
const openapi002 = load('002-account-privacy-backoffice');
const components = asObj(openapi.components, 'components');
const schemas = asObj(components.schemas, 'schemas');
const schemas007 = asObj(asObj(openapi007.components, 'components007').schemas, 'schemas007');
const schemas002 = asObj(asObj(openapi002.components, 'components002').schemas, 'schemas002');
const paths = asObj(openapi.paths, 'paths');
const contractResolver = makeContractResolver(schemas);
const resolver002 = makeContractResolver(schemas002);

// ---------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------

function diffsOf(
  contractName: string,
  zod: z.ZodType,
  opts: { inputOnly?: boolean; contract?: Json; resolver?: typeof contractResolver } = {},
): string[] {
  const z1 = zodJson(zod, opts.inputOnly ?? false);
  const diffs: string[] = [];
  compare(
    contractName,
    norm((opts.contract ?? schemas)[contractName], opts.resolver ?? contractResolver),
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
const ID2 = '1'.repeat(26);
const ID3 = '2'.repeat(26);
const SUB = '11111111-2222-4333-8444-555555555555';
const SUB2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const NOW = '2026-12-01T10:00:00.000Z';
const MODEL = 'eu.amazon.nova-2-lite-v1:0';
const MODEL2 = 'eu.anthropic.claude-haiku-4-5-20251001-v1:0';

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
const paramRefs = (key: string): string[] => {
  const path = key.split(' ')[1]!.replace(/^\/v1/, '');
  const pathLevel = (asObj(paths[path], path).parameters as Json[] | undefined) ?? [];
  const opLevel = (operation(key).parameters as Json[] | undefined) ?? [];
  return [...pathLevel, ...opLevel].map((p) => String(p.$ref ?? p.name));
};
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

// ---------------------------------------------------------------------------------------------------------------
// Inventory of the component schemas
// ---------------------------------------------------------------------------------------------------------------

/** Object and union component schemas -> Zod mirror (compared generically, nested levels included). */
const MIRRORS: Record<string, { zod: z.ZodType; inputOnly?: boolean }> = {
  FileLimits: { zod: FileLimitsSchema },
  ImportAllowance: { zod: ImportAllowanceSchema },
  // The text has a `.transform` (sanitising): the request side is the input side.
  FeedbackCreate: { zod: FeedbackCreateSchema, inputOnly: true },
  FeedbackContext: { zod: FeedbackContextSchema },
  FeedbackCreated: { zod: FeedbackCreatedSchema },
  PagePermission: { zod: PagePermissionSchema },
  FeedbackSummary: { zod: FeedbackSummarySchema },
  FeedbackDetail: { zod: FeedbackDetailSchema, inputOnly: true },
  FeedbackPage: { zod: FeedbackPageSchema },
  FeedbackPageUrl: { zod: FeedbackPageUrlSchema },
  ModelSettings: { zod: ModelSettingsSchema },
  AiConfigUpdate: { zod: AiConfigUpdateSchema },
  ApprovalRecord: { zod: ApprovalRecordSchema },
  AllowedModelView: { zod: AllowedModelViewSchema },
  AiConfigHistoryEntry: { zod: AiConfigHistoryEntrySchema },
  AiConfigView: { zod: AiConfigViewSchema },
};
/** Scalars and enums: checked below by samples (patterns, limits, enum values). */
const SCALARS = ['Id26', 'LocalDate', 'Instant', 'ModelId', 'FeedbackCategory', 'FeedbackText'];
/** Error model, checked in its own section. */
const MODEL_SCHEMAS = ['ErrorCode', 'ValidationIssue', 'ApiError', 'GatewayError'];

/**
 * `boundedInt` is `z.number().superRefine(...)` (the issue must be `out_of_bounds` with params, never Zod's `too_small`),
 * so its JSON Schema type is `number` where the contract says `integer`. Integrality is checked by sample below.
 */
const INTEGER_BLIND = (d: string): boolean => d.endsWith(': type contract=integer zod=number');

describe('openapi 008 component schemas vs Zod [NFR-032]', () => {
  it('[NFR-032] every component schema is mirrored, a checked scalar or the error model', () => {
    expect(Object.keys(schemas).sort()).toEqual(
      [...Object.keys(MIRRORS), ...SCALARS, ...MODEL_SCHEMAS].sort(),
    );
  });

  it('[NFR-032] the comparator detects drift (property, nullability, enum, required, strictness, type)', () => {
    expect(diffsOf('PagePermission', PagePermissionSchema)).toEqual([]);
    const original = schemas.PagePermission;
    const check = (mutate: (c: Json) => void, expected: RegExp): void => {
      const c = JSON.parse(JSON.stringify(original)) as Json;
      mutate(c);
      schemas.PagePermission = c;
      try {
        expect(diffsOf('PagePermission', PagePermissionSchema).join(' ; ')).toMatch(expected);
      } finally {
        schemas.PagePermission = original;
      }
    };
    check((c) => {
      asObj(c.properties, 'p').extra = { type: 'string' };
    }, /only in contract=\[extra\]/);
    check((c) => {
      c.required = ['state', 'until'];
    }, /required contract/);
    check((c) => {
      c.additionalProperties = true;
    }, /strictness/);
    check((c) => {
      asObj(c.properties, 'p').state = { type: 'string', enum: ['none', 'active'] };
    }, /enum contract/);
    check((c) => {
      asObj(c.properties, 'p').until = { type: 'integer' };
    }, /type contract=integer zod=string/);
  });

  it.each(Object.keys(MIRRORS).map((n) => [n] as const))(
    '[NFR-032] %s: properties, required keys, strictness, nullability, enums, bounds and branches agree with Zod',
    (name) => {
      const m = MIRRORS[name]!;
      expect(
        diffsOf(name, m.zod, { inputOnly: m.inputOnly ?? false }).filter((d) => !INTEGER_BLIND(d)),
      ).toEqual([]);
    },
  );

  it('[NFR-032] the bounded integers of the contract are integers in Zod (`boundedInt` is a number refine, so JSON Schema says `number`)', () => {
    const q = (v: number): string[] =>
      wireIssues(AiConfigUpdateSchema, {
        activeModelId: MODEL,
        modelSettings: {},
        monthlyImportQuota: v,
        spendCapUsd: 1,
        fileLimits: { maxFiles: 10, maxPages: 30 },
        reason: 'abc',
      }).map((i) => i.code);
    expect(q(20)).toEqual([]);
    expect(q(20.5)).toEqual(['out_of_bounds']);
    expect(FileLimitsSchema.safeParse({ maxFiles: 5.5, maxPages: 30 }).success).toBe(false);
    expect(
      ModelSettingsSchema.safeParse({ maxOutputTokens: 2000.5, temperature: 0, timeoutSeconds: 60 })
        .success,
    ).toBe(false);
    expect(
      ModelSettingsSchema.safeParse({ maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60.5 })
        .success,
    ).toBe(false);
  });

  it('[NFR-032] FeedbackCreate is a union on `category`: the 4 general categories, and `extraction_problem` with a required importRef', () => {
    const c = norm(schemas.FeedbackCreate, contractResolver);
    expect(c.branches).toHaveLength(2);
    const [general, report] = c.branches!;
    expect(Object.keys(general!.props!).sort()).toEqual(['category', 'context', 'text']);
    expect(Object.keys(report!.props!).sort()).toEqual([
      'category',
      'context',
      'importRef',
      'text',
    ]);
    expect(general!.required).toEqual(['category', 'text']);
    expect(report!.required).toEqual(['category', 'importRef', 'text']);
  });

  it('[NFR-032] scalar enums and patterns of the contract hold in Zod', () => {
    // FeedbackCategory: same values, same order as the shared list (the contract lists extraction_problem last)
    expect(asObj(schemas.FeedbackCategory, 'fc').enum).toEqual([...FEEDBACK_CATEGORIES]);
    expect([...FeedbackCategorySchema.options]).toEqual([...FEEDBACK_CATEGORIES]);
    // ModelId pattern and length
    const modelId = asObj(schemas.ModelId, 'mid');
    const modelPattern = new RegExp(String(modelId.pattern));
    for (const [v, ok] of [
      [MODEL, true],
      [MODEL2, true],
      ['eu.meta.llama3-1-8b-instruct-v1', true],
      ['us.amazon.nova-2-lite-v1:0', false],
      ['amazon.nova-2-lite-v1:0', false],
      ['eu.Amazon.nova', false],
      ['eu.', false],
    ] as const) {
      expect(modelPattern.test(v), v).toBe(ok);
      expect(ModelIdSchema.safeParse(v).success, v).toBe(ok);
    }
    const maxModel = Number(modelId.maxLength);
    expect(ModelIdSchema.safeParse(`eu.${'a'.repeat(maxModel - 3)}`).success).toBe(true);
    expect(ModelIdSchema.safeParse(`eu.${'a'.repeat(maxModel - 2)}`).success).toBe(false);
    // Id26 and LocalDate
    const idPattern = new RegExp(String(asObj(schemas.Id26, 'id').pattern));
    expect(idPattern.test(ID)).toBe(true);
    expect(idPattern.test('U'.repeat(26))).toBe(false);
    const datePattern = new RegExp(String(asObj(schemas.LocalDate, 'ld').pattern));
    expect(datePattern.test('2026-12-01')).toBe(true);
    expect(datePattern.test('01/12/2026')).toBe(false);
    expect(ImportAllowanceSchema.safeParse({ ...allowance, resetsOn: '01/12/2026' }).success).toBe(
      false,
    );
    expect(
      FeedbackPageUrlSchema.safeParse({ url: 'https://s3.example/x', expiresAt: 'not a date' })
        .success,
    ).toBe(false);
  });

  it('[NFR-032] the contract ETag pattern is the platform `"v<n>"` header', () => {
    const etag = new RegExp(
      String(
        asObj(asObj(components.headers, 'h').ETag, 'e').schema &&
          asObj(asObj(asObj(components.headers, 'h').ETag, 'e').schema, 's').pattern,
      ),
    );
    expect(etag.test('"v0"')).toBe(true);
    expect(etag.test('"v12"')).toBe(true);
    expect(etag.test('v12')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Samples valid for the contract parse with Zod
// ---------------------------------------------------------------------------------------------------------------

const allowance = {
  monthlyQuota: 20,
  used: 18,
  remaining: 2,
  resetsOn: '2026-12-01',
  aiPaused: false,
  pause: null,
  limits: { maxFiles: 10, maxPages: 30 },
};
const modelView = {
  modelId: MODEL,
  label: 'Amazon Nova 2 Lite',
  pricesUsdPer1M: { input: 0.3, output: 2.5, cacheRead: 0.075, cacheWrite: 0.3 },
  approval: {
    reportRef: 'docs/quality/008/benchmark.md',
    passedOn: '2026-11-30',
    synthetic: false,
  },
  active: true,
  isDeployDefault: true,
  settings: { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: 60 },
};
const aiConfigView = {
  version: 3,
  processor: { displayName: 'Amazon Bedrock', region: 'eu' },
  activeModelId: MODEL,
  effectiveModelId: MODEL,
  monthlyImportQuota: 20,
  spendCapUsd: 15,
  fileLimits: { maxFiles: 10, maxPages: 30 },
  models: [modelView, { ...modelView, modelId: MODEL2, approval: null, active: false }],
  bounds: { spendCapMaxUsd: 20 },
  spend: {
    month: '2026-12',
    spentUsd: 12.34,
    percentOfCap: 82,
    aiPaused: false,
    resumesOn: '2027-01-01',
    threshold80At: NOW,
    threshold100At: NOW,
  },
  history: [
    {
      changedAt: NOW,
      by: SUB,
      fromVersion: 2,
      toVersion: 3,
      changed: ['activeModelId', 'spendCapUsd'],
      reason: 'Better handwriting results',
    },
  ],
  warnings: ['active_model_not_deployed', 'active_model_not_benchmarked'],
};
const feedbackDetail = {
  userId: SUB,
  feedbackId: ID,
  category: 'extraction_problem',
  status: 'open',
  createdAt: NOW,
  text: 'Le numéro de lot est A123B',
  context: { screen: '/app/imports/:id' },
  importRef: { importId: ID2, proposalId: ID3, field: 'batch', page: 2 },
  pagePermission: { state: 'active', until: NOW },
  canResolve: true,
  canViewPage: true,
  version: 1,
};

describe('openapi 008 samples valid for the contract parse with Zod [NFR-032]', () => {
  it('[FR-148] the contract allowance examples parse (two left, paused with resumesOn)', () => {
    expect(
      ImportAllowanceSchema.parse(example('GET /v1/me/import-allowance', '200', 'twoLeft')),
    ).toMatchObject({ remaining: 2, aiPaused: false, pause: null });
    expect(
      ImportAllowanceSchema.parse(example('GET /v1/me/import-allowance', '200', 'paused')),
    ).toMatchObject({ aiPaused: true, pause: { reason: 'spend_cap', resumesOn: '2026-12-01' } });
    // `resumesOn` is absent when the cap is 0; the pause reason is the one value `spend_cap`
    expect(
      ImportAllowanceSchema.safeParse({
        ...allowance,
        aiPaused: true,
        pause: { reason: 'spend_cap' },
      }).success,
    ).toBe(true);
    expect(
      ImportAllowanceSchema.safeParse({ ...allowance, aiPaused: true, pause: { reason: 'other' } })
        .success,
    ).toBe(false);
  });

  it('[FR-211] the contract feedback examples parse and the schema keeps the plain text', () => {
    const idea = FeedbackCreateSchema.parse(requestExample('POST /v1/feedback', 'idea'));
    expect(idea).toMatchObject({ category: 'idea', context: { screen: '/app/calendar' } });
    const report = FeedbackCreateSchema.parse(requestExample('POST /v1/feedback', 'report'));
    expect(report).toMatchObject({
      category: 'extraction_problem',
      importRef: { field: 'batch', allowPage: true },
    });
  });

  it('[FR-196] the contract AI configuration example parses with the deploy cap maximum', () => {
    const body = requestExample('PUT /v1/admin/ai-config', 'switch');
    expect(AiConfigUpdateSchema.safeParse(body).success).toBe(true);
    expect(createAiConfigUpdateSchema({ spendCapMaxUsd: 20 }).safeParse(body).success).toBe(true);
    expect(createAiConfigUpdateSchema({ spendCapMaxUsd: 10 }).safeParse(body).success).toBe(false);
  });

  it('[FR-197] [FR-198] view, summary, detail, created, page and URL samples parse', () => {
    expect(AiConfigViewSchema.safeParse(aiConfigView).success).toBe(true);
    // never saved: version 0, no history, no warning, no threshold
    expect(
      AiConfigViewSchema.safeParse({
        ...aiConfigView,
        version: 0,
        history: [],
        warnings: undefined,
        spend: { month: '2026-12', spentUsd: 0, percentOfCap: 0, aiPaused: false },
      }).success,
    ).toBe(true);
    expect(FeedbackDetailSchema.safeParse(feedbackDetail).success).toBe(true);
    expect(
      FeedbackDetailSchema.safeParse({
        ...feedbackDetail,
        category: 'idea',
        status: 'resolved',
        resolvedAt: NOW,
        resolvedBy: SUB2,
        importRef: undefined,
        context: undefined,
        pagePermission: { state: 'none' },
        canResolve: undefined,
        canViewPage: undefined,
      }).success,
    ).toBe(true);
    expect(
      FeedbackPageSchema.safeParse({
        items: [
          {
            userId: SUB,
            feedbackId: ID,
            category: 'bug',
            status: 'open',
            createdAt: NOW,
            textPreview: 'x'.repeat(FEEDBACK_LIMITS.previewMax),
            hasImportRef: false,
            pagePermission: { state: 'ended', until: NOW },
          },
        ],
        nextCursor: 'abc',
      }).success,
    ).toBe(true);
    expect(
      FeedbackCreatedSchema.safeParse({
        feedbackId: ID,
        category: 'extraction_problem',
        status: 'open',
        createdAt: NOW,
        pagePermissionUntil: NOW,
      }).success,
    ).toBe(true);
    expect(
      FeedbackPageUrlSchema.safeParse({
        url: 'https://bucket.s3.eu-west-1.amazonaws.com/p?X=1',
        expiresAt: NOW,
      }).success,
    ).toBe(true);
  });

  it('[NFR-032] history `changed` keys and view warnings are the contract enums', () => {
    const changed = asObj(
      asObj(asObj(schemas.AiConfigHistoryEntry, 'h').properties, 'p').changed,
      'c',
    );
    expect(asObj(changed.items, 'i').enum).toEqual([...AI_CONFIG_HISTORY_CHANGED_KEYS]);
    const warnings = asObj(asObj(asObj(schemas.AiConfigView, 'v').properties, 'p').warnings, 'w');
    expect(asObj(warnings.items, 'i').enum).toEqual([...AI_CONFIG_WARNINGS]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Bounds, refine codes and limits written in the contract
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 008 bounds, refine codes and limits [FR-196] [FR-197] [FR-198] [FR-211]', () => {
  const updateProps = asObj(asObj(schemas.AiConfigUpdate, 'u').properties, 'p');
  const settingsProps = asObj(asObj(schemas.ModelSettings, 'm').properties, 'p');
  const fileProps = asObj(asObj(schemas.FileLimits, 'f').properties, 'p');
  const baseUpdate = {
    activeModelId: MODEL,
    modelSettings: {},
    monthlyImportQuota: 20,
    spendCapUsd: 5,
    fileLimits: { maxFiles: 10, maxPages: 30 },
    reason: 'Because',
  };
  const issuesFor = (patch: Record<string, unknown>, max?: number): WireIssue[] =>
    wireIssues(createAiConfigUpdateSchema(max === undefined ? {} : { spendCapMaxUsd: max }), {
      ...baseUpdate,
      ...patch,
    });

  /** [path, contract node with min and max] -> out_of_bounds at min - 1 and max + 1 with the contract params. */
  const BOUNDED: [string, Json, (v: number) => Record<string, unknown>][] = [
    [
      'monthlyImportQuota',
      asObj(updateProps.monthlyImportQuota, 'q'),
      (v) => ({ monthlyImportQuota: v }),
    ],
    [
      'fileLimits.maxFiles',
      asObj(fileProps.maxFiles, 'f'),
      (v) => ({ fileLimits: { maxFiles: v, maxPages: 30 } }),
    ],
    [
      'fileLimits.maxPages',
      asObj(fileProps.maxPages, 'p'),
      (v) => ({ fileLimits: { maxFiles: 10, maxPages: v } }),
    ],
    [
      'modelSettings.maxOutputTokens',
      asObj(settingsProps.maxOutputTokens, 't'),
      (v) => ({
        modelSettings: { [MODEL]: { maxOutputTokens: v, temperature: 0, timeoutSeconds: 60 } },
      }),
    ],
    [
      'modelSettings.timeoutSeconds',
      asObj(settingsProps.timeoutSeconds, 's'),
      (v) => ({
        modelSettings: { [MODEL]: { maxOutputTokens: 2000, temperature: 0, timeoutSeconds: v } },
      }),
    ],
  ];

  it.each(BOUNDED.map((b) => [b[0], b[1], b[2]] as const))(
    '[FR-197] %s: the contract minimum and maximum are accepted, one outside is `out_of_bounds` with params.min and params.max',
    (name, node, build) => {
      const min = Number(node.minimum);
      const max = Number(node.maximum);
      expect(Number.isFinite(min) && Number.isFinite(max), name).toBe(true);
      expect(issuesFor(build(min))).toEqual([]);
      expect(issuesFor(build(max))).toEqual([]);
      for (const v of [min - 1, max + 1]) {
        const issues = issuesFor(build(v));
        expect(issues, `${name} ${v}`).toHaveLength(1);
        expect(issues[0]).toMatchObject({ code: 'out_of_bounds', params: { min, max } });
      }
      // never Zod's own `too_small` or `too_big`
      expect(issuesFor(build(min - 1)).map((i) => i.code)).not.toContain('too_small');
    },
  );

  it('[FR-197] the contract bounds are the shared bounds, and the defaults are the contract defaults', () => {
    const B = AI_CONFIG_BOUNDS;
    expect([updateProps.monthlyImportQuota]).toEqual([
      expect.objectContaining({
        minimum: B.monthlyImportQuota.min,
        maximum: B.monthlyImportQuota.max,
      }),
    ]);
    expect(fileProps.maxFiles).toMatchObject({ minimum: B.maxFiles.min, maximum: B.maxFiles.max });
    expect(fileProps.maxPages).toMatchObject({ minimum: B.maxPages.min, maximum: B.maxPages.max });
    expect(settingsProps.maxOutputTokens).toMatchObject({
      minimum: B.maxOutputTokens.min,
      maximum: B.maxOutputTokens.max,
      default: AI_CONFIG_DEFAULT_MODEL_SETTINGS.maxOutputTokens,
    });
    expect(settingsProps.temperature).toMatchObject({
      minimum: B.temperature.min,
      maximum: B.temperature.max,
      multipleOf: 0.1,
      default: AI_CONFIG_DEFAULT_MODEL_SETTINGS.temperature,
    });
    expect(settingsProps.timeoutSeconds).toMatchObject({
      minimum: B.timeoutSeconds.min,
      maximum: B.timeoutSeconds.max,
      default: AI_CONFIG_DEFAULT_MODEL_SETTINGS.timeoutSeconds,
    });
    // the defaults of the file limits are the maxima of the contract
    expect(AI_CONFIG_DEFAULT_FILE_LIMITS).toEqual({
      maxFiles: asObj(fileProps.maxFiles, 'f').maximum,
      maxPages: asObj(fileProps.maxPages, 'p').maximum,
    });
    const reason = asObj(updateProps.reason, 'r');
    expect(reason).toMatchObject({ minLength: B.reasonMin, maxLength: B.reasonMax });
    expect(asObj(updateProps.modelSettings, 'ms').maxProperties).toBe(B.maxModelSettings);
    expect(asObj(asObj(schemas.AiConfigView, 'v').properties, 'p').history).toMatchObject({
      maxItems: B.historyPage,
    });
    expect(asObj(asObj(schemas.AiConfigView, 'v').properties, 'p').models).toMatchObject({
      maxItems: B.maxModelSettings,
    });
  });

  it('[FR-197] temperature: multiples of 0.1 from 0 to 1, anything else is `out_of_bounds` 0..1', () => {
    const t = (v: number): WireIssue[] =>
      issuesFor({
        modelSettings: { [MODEL]: { maxOutputTokens: 2000, temperature: v, timeoutSeconds: 60 } },
      });
    for (const v of [0, 0.1, 0.3, 0.7, 1]) expect(t(v), String(v)).toEqual([]);
    for (const v of [-0.1, 1.1, 0.25]) {
      expect(t(v)[0], String(v)).toMatchObject({
        code: 'out_of_bounds',
        params: { min: 0, max: 1 },
      });
    }
  });

  it('[FR-196] reason: 3 to 500 characters after trim; a shorter or longer one is refused', () => {
    expect(issuesFor({ reason: 'abc' })).toEqual([]);
    expect(issuesFor({ reason: 'a'.repeat(500) })).toEqual([]);
    expect(issuesFor({ reason: '  ab  ' }).map((i) => i.path)).toEqual(['reason']);
    expect(issuesFor({ reason: 'a'.repeat(501) }).map((i) => i.path)).toEqual(['reason']);
  });

  it('[FR-198] spendCapUsd: 0 to the deploy maximum in steps of 0.01; above the maximum is `out_of_bounds` with min and max', () => {
    expect(issuesFor({ spendCapUsd: 0 }, 20)).toEqual([]);
    expect(issuesFor({ spendCapUsd: 20 }, 20)).toEqual([]);
    expect(issuesFor({ spendCapUsd: 0.2 }, 0.2)).toEqual([]);
    expect(issuesFor({ spendCapUsd: 0.07 }, 20)).toEqual([]);
    expect(issuesFor({ spendCapUsd: 20.01 }, 20)[0]).toMatchObject({
      path: 'spendCapUsd',
      code: 'out_of_bounds',
      params: { min: 0, max: 20 },
    });
    expect(issuesFor({ spendCapUsd: 0.21 }, 0.2)[0]).toMatchObject({
      code: 'out_of_bounds',
      params: { min: 0, max: 0.2 },
    });
    for (const v of [-1, 0.001, 1.005]) {
      expect(issuesFor({ spendCapUsd: v }, 20)[0], String(v)).toMatchObject({
        code: 'out_of_bounds',
      });
    }
    const cap = asObj(updateProps.spendCapUsd, 'cap');
    expect(cap).toMatchObject({ type: 'number', minimum: 0, multipleOf: 0.01 });
    expect(String(cap.description)).toContain('out_of_bounds');
  });

  it('[FR-199] the processor and the region are not editable: the update body is strict and the view says read-only', () => {
    for (const key of ['processor', 'region', 'models', 'allowedModels', 'prices', 'spentUsd']) {
      expect(
        wireIssues(AiConfigUpdateSchema, { ...baseUpdate, [key]: 'x' }).map((i) => i.code),
        key,
      ).toContain('unrecognized_keys');
    }
    const processor = asObj(
      asObj(asObj(schemas.AiConfigView, 'v').properties, 'p').processor,
      'pr',
    );
    expect(String(processor.description)).toContain('Read-only');
    expect(asObj(asObj(processor.properties, 'pp').region, 'r').enum).toEqual(['eu']);
    expect(Object.keys(asObj(schemas.AiConfigUpdate, 'u').properties as Json)).not.toContain(
      'processor',
    );
  });

  it('[FR-211] feedback text: 1 to 2,000 code points after trim; empty is `too_small`, over is `too_big` with params.maximum', () => {
    const text = asObj(schemas.FeedbackText, 'ft');
    expect(text).toMatchObject({ minLength: 1, maxLength: FEEDBACK_LIMITS.textMax });
    expect(String(text.description)).toContain('params.maximum = 2000');
    const max = Number(text.maxLength);
    const post = (t: string): WireIssue[] =>
      wireIssues(FeedbackCreateSchema, { category: 'bug', text: t });
    expect(post('x')).toEqual([]);
    expect(post('x'.repeat(max))).toEqual([]);
    // code points, not UTF-16 units: 2,000 emoji are 4,000 units
    expect(post('😀'.repeat(max))).toEqual([]);
    expect(post('😀'.repeat(max + 1))[0]).toMatchObject({
      path: 'text',
      code: 'too_big',
      params: { maximum: max },
    });
    expect(post('x'.repeat(max + 1))[0]).toMatchObject({
      code: 'too_big',
      params: { maximum: max },
    });
    expect(post('')[0]).toMatchObject({ path: 'text', code: 'too_small' });
    // trim and control characters are applied before the length rules
    expect(post('   \u0000\u0007  ')[0]).toMatchObject({ code: 'too_small' });
    expect(FeedbackTextSchema.parse('  a\u0000b\r\nc\td\u0007  ')).toBe('ab\nc\td');
    // the detail text and the summary preview carry the same limits
    expect(FeedbackSummarySchema.shape.textPreview.safeParse('x'.repeat(120)).success).toBe(true);
    expect(FeedbackSummarySchema.shape.textPreview.safeParse('x'.repeat(121)).success).toBe(false);
    expect(
      asObj(asObj(asObj(schemas.FeedbackSummary, 's').properties, 'p').textPreview, 't').maxLength,
    ).toBe(120);
  });

  it('[FR-211] `importRef` belongs to `extraction_problem` only, and `extraction_problem` requires it', () => {
    const ref = { importId: ID, proposalId: ID2, field: 'batch', allowPage: false };
    expect(
      wireIssues(FeedbackCreateSchema, {
        category: 'extraction_problem',
        text: 't',
        importRef: ref,
      }),
    ).toEqual([]);
    expect(
      wireIssues(FeedbackCreateSchema, { category: 'extraction_problem', text: 't' }).length,
    ).toBeGreaterThan(0);
    for (const category of ['bug', 'idea', 'rule_error', 'other']) {
      expect(wireIssues(FeedbackCreateSchema, { category, text: 't' }), category).toEqual([]);
      expect(
        wireIssues(FeedbackCreateSchema, { category, text: 't', importRef: ref }).map(
          (i) => i.code,
        ),
        category,
      ).toContain('unrecognized_keys');
    }
    expect(
      wireIssues(FeedbackCreateSchema, { category: 'unknown', text: 't' }).length,
    ).toBeGreaterThan(0);
    // every importRef key is required (allowPage included)
    for (const key of Object.keys(ref)) {
      const partial = { ...ref } as Record<string, unknown>;
      delete partial[key];
      expect(
        wireIssues(FeedbackCreateSchema, {
          category: 'extraction_problem',
          text: 't',
          importRef: partial,
        }).length,
        key,
      ).toBeGreaterThan(0);
    }
  });

  it('[FR-211] `context.screen` is a route pattern (never an id or a query) and `importRef.field` an identifier', () => {
    const screenPattern = asObj(
      asObj(asObj(schemas.FeedbackContext, 'c').properties, 'p').screen,
      's',
    ).pattern;
    const reportBranch = asObj((asObj(schemas.FeedbackCreate, 'fc').oneOf as Json[])[1], 'b');
    const fieldPattern = asObj(
      asObj(asObj(reportBranch.properties, 'p').importRef, 'r').properties,
      'rp',
    ).field;
    const screen = new RegExp(String(screenPattern));
    for (const [v, ok] of [
      ['/app/calendar', true],
      ['/app/imports/:id/review', true],
      ['/app/imports/:importId/review', false],
      ['/', false],
      ['app/calendar', false],
      ['/app/calendar?x=1', false],
      ['/App', false],
      [`/${'a'.repeat(121)}`, false],
    ] as const) {
      expect(screen.test(v), v).toBe(ok);
      expect(FeedbackContextSchema.safeParse({ screen: v }).success, v).toBe(ok);
    }
    const field = new RegExp(String(asObj(fieldPattern, 'fp').pattern));
    for (const [v, ok] of [
      ['batch', true],
      ['vaccineName', true],
      ['a'.repeat(40), true],
      ['a'.repeat(41), false],
      ['1batch', false],
      ['batch name', false],
      ['', false],
    ] as const) {
      expect(field.test(v), v).toBe(ok);
      expect(
        FeedbackCreateSchema.safeParse({
          category: 'extraction_problem',
          text: 't',
          importRef: { importId: ID, proposalId: ID2, field: v, allowPage: true },
        }).success,
        v,
      ).toBe(ok);
    }
  });

  it('[FR-212] GET /admin/feedback query: names, defaults and bounds of the contract hold', () => {
    const params = (
      (operation('GET /v1/admin/feedback').parameters as Json[] | undefined) ?? []
    ).filter((p) => p.in === 'query');
    const g = z.toJSONSchema(FeedbackListQuerySchema, {
      io: 'input',
      unrepresentable: 'any',
    }) as Json;
    expect(params.map((p) => String(p.name)).sort()).toEqual(
      Object.keys(asObj(g.properties, 'p')).sort(),
    );
    expect(params.filter((p) => p.required === true)).toEqual([]);
    const byName = Object.fromEntries(
      params.map((p) => [String(p.name), asObj(p.schema, String(p.name))]),
    );
    expect(byName.status).toMatchObject({ enum: ['open', 'resolved'], default: 'open' });
    expect(FeedbackListQuerySchema.parse({}).status).toBe(byName.status!.default);
    expect(FeedbackListQuerySchema.parse({}).limit).toBe(byName.limit!.default);
    const limit = byName.limit!;
    for (const [v, ok] of [
      [limit.minimum, true],
      [limit.maximum, true],
      [Number(limit.minimum) - 1, false],
      [Number(limit.maximum) + 1, false],
    ] as const) {
      expect(
        FeedbackListQuerySchema.safeParse({ limit: String(v) }).success,
        `limit ${String(v)}`,
      ).toBe(ok);
    }
    const cursor = Number(byName.cursor!.maxLength);
    expect(FeedbackListQuerySchema.safeParse({ cursor: 'c'.repeat(cursor) }).success).toBe(true);
    expect(FeedbackListQuerySchema.safeParse({ cursor: 'c'.repeat(cursor + 1) }).success).toBe(
      false,
    );
    expect(FeedbackListQuerySchema.safeParse({ category: 'rule_error' }).success).toBe(true);
    expect(FeedbackListQuerySchema.safeParse({ category: 'nope' }).success).toBe(false);
    expect(FeedbackListQuerySchema.safeParse({ __unknown: '1' }).success).toBe(false);
    // the page holds at most `limit` maximum items
    expect(
      asObj(asObj(asObj(schemas.FeedbackPage, 'p').properties, 'pp').items, 'i').maxItems,
    ).toBe(limit.maximum);
  });

  it('[FR-212] path parameters: `userId` is a UUID (case kept), `feedbackId` an Id26', () => {
    expect(FeedbackParamsSchema.safeParse({ userId: SUB, feedbackId: ID }).success).toBe(true);
    expect(
      FeedbackParamsSchema.safeParse({ userId: SUB.toUpperCase(), feedbackId: ID }).success,
    ).toBe(true);
    expect(FeedbackParamsSchema.safeParse({ userId: 'nope', feedbackId: ID }).success).toBe(false);
    expect(
      FeedbackParamsSchema.safeParse({ userId: SUB, feedbackId: 'U'.repeat(26) }).success,
    ).toBe(false);
    const paramsSchemas = asObj(components.parameters, 'params');
    expect(asObj(paramsSchemas.UserId, 'u')).toMatchObject({
      in: 'path',
      required: true,
      schema: { format: 'uuid' },
    });
    expect(asObj(paramsSchemas.FeedbackId, 'f')).toMatchObject({ in: 'path', required: true });
    expect(JSON.stringify(asObj(paramsSchemas.FeedbackId, 'f').schema)).toContain(
      '#/components/schemas/Id26',
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Error model: issue codes, reasons, limits, error code list
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 008 error model: ValidationIssue codes, reasons and limits [FR-090]', () => {
  const issueDescription = String(
    asObj(asObj(asObj(schemas.ValidationIssue, 'vi').properties, 'p').code, 'code').description,
  );
  const listed = [
    ...new Set(
      issueDescription.split(/[\s,().:;`]+/).filter((w) => /^[a-z0-9]+(_[a-z0-9]+)+$/.test(w)),
    ),
  ]
    .filter((c) => c !== 'invalid_format')
    .sort();
  const details = asObj(asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details, 'd');
  const detailProps = asObj(details.properties, 'dp');
  const reasons = asObj(detailProps.reason, 'r').enum as string[];
  const limits = asObj(detailProps.limit, 'l').enum as string[];

  it('[FR-090] the contract lists the 7 issue codes of 008 (the If-Match code is documented separately)', () => {
    expect(listed).toEqual([...GOVERNANCE_ISSUE_CODES].sort());
    expect(issueDescription).toContain('header.If-Match');
    expect(issueDescription).toMatch(/`required` or `invalid_format`/);
  });

  it.each(GOVERNANCE_ISSUE_CODES.map((c) => [c] as const))(
    '[FR-090] issue code %s is emitted by the services or the shared schemas',
    (code) => {
      expect(productionSource).toMatch(new RegExp(`code: '${code}'`));
    },
  );

  it('[FR-090] `too_many_files` and `too_many_pages` carry `params.max`: the absolute limit in the schema, the configured one in the service', () => {
    const sizeFile = { mime: 'image/jpeg', sizeBytes: 1000 };
    const eleven = Array.from({ length: 11 }, () => sizeFile);
    const files = wireIssues(ImportCreateSchema, { target: { kind: 'new_pet' }, files: eleven });
    expect(files).toContainEqual(
      expect.objectContaining({ code: 'too_many_files', params: { max: 10 } }),
    );
    const pages = wireIssues(ImportCreateSchema, {
      target: { kind: 'new_pet' },
      files: Array.from({ length: 4 }, () => ({ ...sizeFile, estimatedPages: 8 })),
    });
    expect(pages).toContainEqual(
      expect.objectContaining({ code: 'too_many_pages', params: { max: 30 } }),
    );
    const create = readSource('services/api/src/imports/routes/create.ts');
    expect(create).toMatch(/params: \{ max \}/);
    expect(create).toMatch(/overConfiguredLimit\('too_many_files', maxFiles\)/);
    expect(create).toMatch(/overConfiguredLimit\('too_many_pages', maxPages\)/);
    expect(String(operation('GET /v1/me/import-allowance').summary)).toContain('file limits');
    expect(String(openapi.info && asObj(openapi.info, 'info').description)).toMatch(
      /`too_many_files` \/\s+`too_many_pages` with the configured `params.max`/,
    );
  });

  it('[NFR-032] ErrorCode enum equals the shared ERROR_CODES, in order, and equals the 007 enum (008 adds no code)', () => {
    const contract = asObj(schemas.ErrorCode, 'ec').enum as string[];
    expect(contract).toEqual([...ERROR_CODES]);
    expect([...contract].sort()).toEqual([...ErrorCodeSchema.options].sort());
    expect(contract).toEqual(asObj(schemas007.ErrorCode, 'ec007').enum);
    expect(String(asObj(openapi.info, 'info').description)).toContain('No new error code');
  });

  it('[NFR-032] ApiError.details.reason enum is the 007 reasons that 008 reuses plus the 5 reasons of 008, each emitted', () => {
    expect([...reasons].sort()).toEqual(
      [
        'idempotency_key_reused',
        'import_not_ready',
        'no_page_permission',
        'page_permission_ended',
        'page_unavailable',
      ].sort(),
    );
    expect([...GOVERNANCE_ERROR_REASONS].sort()).toEqual([...reasons].sort());
    for (const r of reasons) expect(productionSource, r).toMatch(new RegExp(`['"]${r}['"]`));
    // the page refusals are 404 NOT_FOUND, `import_not_ready` is RESOURCE_READ_ONLY, the replay is VERSION_CONFLICT
    const page = readSource('services/api/src/feedback/routes/page.ts');
    expect(page).toContain("new NotFoundError({ details: { reason: 'page_unavailable' } })");
    expect(readSource('services/api/src/feedback/import-ref.ts')).toContain(
      "new ResourceReadOnlyError({ details: { reason: 'import_not_ready' } })",
    );
    expect(readSource('services/api/src/feedback/routes/create.ts')).toContain(
      "new ConflictError({ details: { reason: 'idempotency_key_reused' } })",
    );
  });

  it('[NFR-032] ApiError.details.limit enum is the shared list with `ai_spend_cap`, each emitted', () => {
    // 010 adds the `trips` limit (its own contract, checked by openapi-010.test.ts)
    expect([...limits].sort()).toEqual(LIMIT_REACHED_LIMITS.filter((l) => l !== 'trips').sort());
    expect(limits.at(-1)).toBe('ai_spend_cap');
    expect(limits).toContain('ai_spend_cap');
    for (const l of limits) expect(productionSource, l).toMatch(new RegExp(`limit: '${l}'`));
    for (const k of [
      'max',
      'used',
      'resetsOn',
      'resumesOn',
      'current',
      'issues',
      'reason',
      'limit',
    ]) {
      expect(detailProps, k).toHaveProperty(k);
    }
    expect(Object.keys(LimitReachedDetailsSchema.shape).sort()).toEqual(
      ['limit', 'max', 'resetsOn', 'resumesOn', 'used'].sort(),
    );
  });

  it('[FR-148] [FR-149] LIMIT_REACHED answers carry the documented details: monthly_imports max, used, resetsOn; ai_spend_cap resumesOn', () => {
    const quota = quotaExceededError({ max: 20, used: 20, resetsOn: '2026-12-01' });
    expect(quota.statusCode).toBe(409);
    expect(quota.toApiError()).toEqual({
      code: 'LIMIT_REACHED',
      message: expect.any(String) as string,
      details: { limit: 'monthly_imports', max: 20, used: 20, resetsOn: '2026-12-01' },
    });
    expect(LimitReachedDetailsSchema.safeParse(quota.details).success).toBe(true);
    const paused = (() => {
      try {
        assertAiNotPaused({ pause: { reason: 'spend_cap', resumesOn: '2027-01-01' } });
      } catch (e) {
        return e as typeof quota;
      }
      throw new Error('expected a LIMIT_REACHED error');
    })();
    expect(paused.statusCode).toBe(409);
    expect(paused.details).toEqual({ limit: 'ai_spend_cap', resumesOn: '2027-01-01' });
    expect(LimitReachedDetailsSchema.safeParse(paused.details).success).toBe(true);
    // cap 0: no resumesOn (the contract says "absent when the cap is 0")
    const capZero = (() => {
      try {
        assertAiNotPaused({ pause: { reason: 'spend_cap' } });
      } catch (e) {
        return e as typeof quota;
      }
      throw new Error('expected a LIMIT_REACHED error');
    })();
    expect(capZero.details).toEqual({ limit: 'ai_spend_cap' });
    expect(() => assertAiNotPaused({ pause: null })).not.toThrow();
    // each ApiError detail key has the contract bounds
    expect(detailProps.max).toMatchObject({ type: 'integer', minimum: 1 });
    expect(detailProps.used).toMatchObject({ type: 'integer', minimum: 0 });
    expect(LimitReachedDetailsSchema.safeParse({ limit: 'monthly_imports', max: 0 }).success).toBe(
      false,
    );
    expect(
      LimitReachedDetailsSchema.safeParse({ limit: 'monthly_imports', used: -1 }).success,
    ).toBe(false);
  });

  it('[NFR-032] ValidationIssue and ApiError keep the platform shape (path of strings and integers, strict, params open)', () => {
    const issue = norm(schemas.ValidationIssue, contractResolver);
    expect(issue.required).toEqual(['code', 'path']);
    expect(issue.closed).toBe(true);
    expect(norm(asObj(issue.props, 'p').params, contractResolver).closed).toBe(false);
    const apiError = norm(schemas.ApiError, contractResolver);
    expect(apiError.required).toEqual(['code', 'message']);
    expect(apiError.closed).toBe(true);
  });

  it('[NFR-032] the rate-limit scopes written in the contract are the shared scopes, with the documented numbers', () => {
    const description = String(
      asObj(asObj(components.responses, 'r').RateLimited, 'rl').description,
    );
    const scopes = [...description.matchAll(/`([a-z]+-[a-z-]+)`/g)].map((m) => m[1]!).sort();
    expect(scopes).toEqual(
      [
        FEEDBACK_RATE_SCOPES.createSub,
        FEEDBACK_RATE_SCOPES.createIp,
        ADMIN_AI_CONFIG_RATE_SCOPE,
      ].sort(),
    );
    expect(String(operation('POST /v1/feedback').description)).toContain(
      `\`${FEEDBACK_RATE_SCOPES.createSub}\` ${FEEDBACK_RATE_LIMITS.createSub.limit}/hour`,
    );
    expect(String(operation('POST /v1/feedback').description)).toContain(
      `\`${FEEDBACK_RATE_SCOPES.createIp}\` ${FEEDBACK_RATE_LIMITS.createIp.limit}/hour`,
    );
    expect(String(operation('PUT /v1/admin/ai-config').description)).toContain(
      `\`${ADMIN_AI_CONFIG_RATE_SCOPE}\` ${ADMIN_AI_CONFIG_RATE_LIMIT.limit}/hour`,
    );
    expect(FEEDBACK_RATE_LIMITS.createSub.windowSec).toBe(3600);
    expect(FEEDBACK_RATE_LIMITS.createIp.windowSec).toBe(3600);
    expect(ADMIN_AI_CONFIG_RATE_LIMIT.windowSec).toBe(3600);
    // the two feedback scopes are applied by the create route, the admin scope by the PUT route
    const rl = readSource('services/api/src/feedback/rate-limits.ts');
    expect(rl).toContain('FEEDBACK_RATE_SCOPES.createSub');
    expect(rl).toContain('FEEDBACK_RATE_SCOPES.createIp');
    expect(readSource('services/api/src/admin/ai-config.ts')).toContain(
      'ADMIN_AI_CONFIG_RATE_SCOPE',
    );
    // 429 carries Retry-After
    expect(JSON.stringify(asObj(components.responses, 'r').RateLimited)).toContain('Retry-After');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Additive changes to 002 and 007
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 008 additions to the 002 and 007 schemas [NFR-032] [FR-148] [FR-197]', () => {
  const info = String(asObj(openapi.info, 'info').description);

  it('[FR-197] AdminMe gains exactly `capabilities` (aiConfig, feedbackInbox: optional booleans), the 002 shape otherwise unchanged', () => {
    // 002 documents the response inline (`roles` only); 008 documents the addition in its description.
    const op002 = asObj(
      asObj(asObj(load('002-account-privacy-backoffice').paths, 'paths002')['/v1/admin/me'], 'me')
        .get,
      'get',
    );
    const body002 = asObj(
      asObj(
        asObj(asObj(asObj(op002.responses, 'r')['200'], '200').content, 'c')['application/json'],
        'j',
      ).schema,
      's',
    );
    expect(Object.keys(asObj(body002.properties, 'p'))).toEqual(['roles']);
    expect(info).toContain(
      '`GET /v1/admin/me` (002): `AdminMe.capabilities` gains `aiConfig` and `feedbackInbox`',
    );
    const z1 = zodJson(AdminMeSchema, false);
    const props = Object.keys(asObj(asObj(z1.node, 'n').properties, 'p')).sort();
    expect(props).toEqual(['capabilities', 'roles']);
    expect(asObj(z1.node, 'n').required).toEqual(['roles']);
    const caps = norm(asObj(asObj(z1.node, 'n').properties, 'p').capabilities, z1.res);
    // `rulesCatalog` is added by spec 009 (capabilities.rulesCatalog), checked by openapi-009.test.ts.
    expect(Object.keys(caps.props!).sort()).toEqual(['aiConfig', 'feedbackInbox', 'rulesCatalog']);
    expect(caps.required).toEqual([]);
    expect(caps.closed).toBe(true);
    for (const k of ['aiConfig', 'feedbackInbox', 'rulesCatalog']) {
      expect(norm(caps.props![k], caps.res).types).toEqual(['boolean']);
    }
    expect(AdminMeSchema.safeParse({ roles: ['support'] }).success).toBe(true);
    expect(
      AdminMeSchema.safeParse({
        roles: ['support'],
        capabilities: { aiConfig: false, feedbackInbox: true },
      }).success,
    ).toBe(true);
    expect(
      AdminMeSchema.safeParse({ roles: ['support'], capabilities: { other: true } }).success,
    ).toBe(false);
  });

  it('[FR-197] the code emits `aiConfig` for admin only and `feedbackInbox` for every staff role', () => {
    const me = readSource('services/api/src/admin/me.ts');
    expect(me).toContain("aiConfig: roles.includes('admin')");
    expect(me).toContain('feedbackInbox: true');
  });

  it('[NFR-032] GET /admin/users/{userId} keeps the 002 shape: the quota is `{ used, limit, month }`', () => {
    expect(
      diffsOf('UserMetadata', UserMetadataSchema, { contract: schemas002, resolver: resolver002 }),
    ).toEqual([]);
    expect(info).toMatch(
      /`quota` is computed for the owner's time-zone month with the\s+configured limit \(CL-28\); shape unchanged/,
    );
    const quota = norm(
      asObj(asObj(schemas002.UserMetadata, 'um').properties, 'p').quota,
      resolver002,
    );
    expect(quota.required).toEqual(['limit', 'month', 'used']);
    // the month is `YYYY-MM`, the same pattern as the spend month of the AI configuration view
    const month = asObj(
      asObj(asObj(asObj(schemas.AiConfigView, 'v').properties, 'p').spend, 's').properties,
      'sp',
    ).month;
    expect(asObj(month, 'm').pattern).toBe('^[0-9]{4}-[0-9]{2}$');
  });

  it('[NFR-032] the 007 operations that 008 changes (create, submit, retry) still exist and document 409 and 400', () => {
    const paths007 = asObj(openapi007.paths, 'paths007');
    for (const [p, m] of [
      ['/imports', 'post'],
      ['/imports/{importId}/submit', 'post'],
      ['/imports/{importId}/retry', 'post'],
    ] as const) {
      const statuses007 = Object.keys(
        asObj(asObj(asObj(paths007[p], p)[m], `${m} ${p}`).responses, 'responses'),
      );
      expect(statuses007, `${m} ${p}`).toContain('409');
    }
    expect(info).toContain(
      '`POST /v1/imports/{importId}/submit` and `POST /v1/imports/{importId}/retry` (007): the same two 409s',
    );
    // the 007 limits stay valid (the 007 enum is a prefix of the 008 enum)
    const limits007 = asObj(
      asObj(asObj(asObj(schemas007.ApiError, 'ae').properties, 'p').details, 'd').properties,
      'dp',
    ).limit as Json;
    const prefix = (limits007.enum as string[]) ?? [];
    expect(prefix.length).toBeGreaterThan(0);
    expect(
      (
        asObj(
          asObj(asObj(asObj(schemas.ApiError, 'ae').properties, 'p').details, 'd').properties,
          'dp',
        ).limit as Json
      ).enum,
    ).toEqual([...prefix, 'ai_spend_cap']);
  });

  it('[FR-149] the import routes use the shared limit helpers, so the 409 and 400 answers of the three 007 routes are the documented ones', () => {
    for (const file of ['create', 'submit', 'retry']) {
      const src = readSource(`services/api/src/imports/routes/${file}.ts`);
      expect(src, file).toMatch(/assertAiNotPaused|quotaExceededError|checkAllowance|allowance/);
    }
    expect(readSource('services/api/src/imports/routes/create.ts')).toContain(
      'checkConfiguredCounts',
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Routes: contract, routers, CDK, staff roles
// ---------------------------------------------------------------------------------------------------------------

describe('openapi 008 routes vs routers, CDK route tables and staff roles [NFR-032] [NFR-010] [NFR-013]', () => {
  const key = (r: { method: unknown; path: string }): string => `${String(r.method)} ${r.path}`;
  const own = (keys: string[]): string[] => keys.filter((k) => contractOps.includes(k));
  const STAFF_OPS = contractOps.filter((k) => k.split(' ')[1]!.startsWith('/v1/admin/'));

  it('[NFR-032] the contract has the 8 operations of 008', () => {
    expect(contractOps).toEqual(
      [
        'GET /v1/me/import-allowance',
        'POST /v1/feedback',
        'GET /v1/admin/ai-config',
        'PUT /v1/admin/ai-config',
        'GET /v1/admin/feedback',
        'GET /v1/admin/feedback/{userId}/{feedbackId}',
        'GET /v1/admin/feedback/{userId}/{feedbackId}/page',
        'POST /v1/admin/feedback/{userId}/{feedbackId}/resolve',
      ].sort(),
    );
    expect(STAFF_OPS).toHaveLength(6);
  });

  it('[NFR-032] the routers serve the 8 operations: allowance in api-imports, 5 in api-feedback, 2 in api-admin', () => {
    const served = [...importRoutes.map(key), ...feedbackRoutes.map(key), ...adminRoutes.map(key)];
    expect(own(served).sort()).toEqual(contractOps);
    expect(importRoutes.map(key)).toContain('GET /v1/me/import-allowance');
    expect(feedbackRoutes.map(key).sort()).toEqual(
      contractOps.filter((k) => /\/v1\/(feedback|admin\/feedback)/.test(k)),
    );
    expect(
      adminRoutes
        .map(key)
        .filter((k) => k.includes('/ai-config'))
        .sort(),
    ).toEqual(['GET /v1/admin/ai-config', 'PUT /v1/admin/ai-config']);
    // each operation is served exactly once across the three routers
    const counts = new Map<string, number>();
    for (const k of served) counts.set(k, (counts.get(k) ?? 0) + 1);
    for (const k of contractOps) expect(counts.get(k), k).toBe(1);
  });

  it('[NFR-032] the CDK route tables serve the same operations', () => {
    const cdk = [...IMPORTS_ROUTES.map(key), ...FEEDBACK_ROUTES.map(key), ...ADMIN_ROUTES.map(key)];
    expect(own(cdk).sort()).toEqual(contractOps);
    expect(FEEDBACK_ROUTES.map(key).sort()).toEqual(feedbackRoutes.map(key).sort());
  });

  it('[NFR-032] no router of 003 to 006 serves a route of 008', async () => {
    const { routes: records } = await import('../../services/api/src/records/handler.ts');
    const { routes: pets } = await import('../../services/api/src/pets/handler.ts');
    const { routes: reminders } = await import('../../services/api/src/reminders/handler.ts');
    const { routes: documents } = await import('../../services/api/src/documents/handler.ts');
    const { routes: contacts } = await import('../../services/api/src/contacts/handler.ts');
    const served = new Set([...records, ...pets, ...reminders, ...documents, ...contacts].map(key));
    for (const k of contractOps) expect(served.has(k), k).toBe(false);
  });

  it('[NFR-010] every 008 route is authenticated: no public route, no security override, 401 documented', () => {
    expect(openapi.security).toEqual([{ cognitoJwt: [] }]);
    for (const k of contractOps) {
      expect(PUBLIC_ROUTES as readonly string[], k).not.toContain(k);
      expect('security' in operation(k) ? operation(k).security : undefined, k).not.toEqual([]);
      expect(statuses(k), k).toContain('401');
      expect(statuses(k), k).toContain('503');
      expect(
        statuses(k).some((c) => c.startsWith('2')),
        `${k} success`,
      ).toBe(true);
      for (const code of statuses(k)) expect(code, k).toMatch(/^[1-5]\d\d$/);
    }
    expect(statuses('GET /v1/me/import-allowance')).toContain('403');
    expect(statuses('POST /v1/feedback')).toContain('403');
  });

  it('[NFR-013] the 6 staff operations document 404 (never 403) and declare `x-staff-roles`; the 2 user routes declare none', () => {
    for (const k of STAFF_OPS) {
      expect(statuses(k), k).toContain('404');
      expect(statuses(k), k).not.toContain('403');
      expect(staffRolesOf(k), k).toBeDefined();
    }
    for (const k of contractOps.filter((x) => !STAFF_OPS.includes(x))) {
      expect(staffRolesOf(k), k).toBeUndefined();
    }
    expect(info007Description()).toContain('gets 404 `NOT_FOUND` (never 403)');
    function info007Description(): string {
      return String(asObj(openapi.info, 'info').description);
    }
  });

  /** Roles of the route options of each staff route, read from the handlers. */
  const ROUTE_FILE: Record<string, string> = {
    'GET /v1/admin/feedback': 'services/api/src/feedback/routes/list.ts',
    'GET /v1/admin/feedback/{userId}/{feedbackId}': 'services/api/src/feedback/routes/get.ts',
    'GET /v1/admin/feedback/{userId}/{feedbackId}/page': 'services/api/src/feedback/routes/page.ts',
    'POST /v1/admin/feedback/{userId}/{feedbackId}/resolve':
      'services/api/src/feedback/routes/resolve.ts',
  };
  const optionRoles = (k: string): string[] => {
    if (k.endsWith('/ai-config')) return [...aiConfigRouteOptions.staff.roles];
    const src = readSource(ROUTE_FILE[k]!);
    const m = /staff:\s*\{\s*roles:\s*\[([^\]]*)\]/.exec(src);
    if (m === null) throw new Error(`no staff options in ${ROUTE_FILE[k]}`);
    return [...m[1]!.matchAll(/'([a-z-]+)'/g)].map((x) => x[1]!);
  };

  it.each(STAFF_OPS.map((k) => [k] as const))(
    '[NFR-013] %s: `x-staff-roles` equals the route options and the cross-account registry',
    (k) => {
      expect([...optionRoles(k)].sort()).toEqual([...staffRolesOf(k)!].sort());
      const entry = staffRoutes008.find((e) => e.routeKey === k);
      expect(entry, 'staffRoutes008 entry').toBeDefined();
      expect([...entry!.roles].sort()).toEqual([...staffRolesOf(k)!].sort());
    },
  );

  it('[NFR-013] the user routes have no staff guard (any signed-in user, staff included)', () => {
    expect(readSource('services/api/src/feedback/routes/create.ts')).not.toMatch(/staff:/);
    expect(readSource('services/api/src/imports/routes/allowance.ts')).not.toMatch(/staff:/);
    expect(String(operation('POST /v1/feedback').description)).toContain(
      'Any signed-in user, staff included',
    );
  });

  it('[NFR-013] the staff guard answers 404 to non-staff and to staff without the route role, for every staff route', async () => {
    const roles = ['support', 'rules-editor', 'admin'] as const;
    const run = async (
      route: readonly string[],
      claimed: readonly string[],
      live: LiveStaff,
    ): Promise<'allowed' | 'not_found'> => {
      clearStaffCache();
      const guard = staffGuard({
        roles: route as never,
        readStaff: () => Promise.resolve(live),
      });
      const request = {
        context: { auth: { sub: SUB, groups: [...claimed] } },
      } as never;
      try {
        await (guard.before as (r: never) => Promise<void>)(request);
        return 'allowed';
      } catch (err) {
        expect(err).toBeInstanceOf(NotFoundError);
        return 'not_found';
      }
    };
    for (const k of STAFF_OPS) {
      const allowed = staffRolesOf(k)!;
      // a non-staff user (no group at all)
      expect(await run(allowed, [], { mfaEnabled: true, groups: [] }), `${k} non-staff`).toBe(
        'not_found',
      );
      for (const role of roles) {
        const live: LiveStaff = { mfaEnabled: true, groups: [role] };
        const expected = allowed.includes(role) ? 'allowed' : 'not_found';
        expect(await run(allowed, [role], live), `${k} ${role}`).toBe(expected);
        // the token claims the role but Cognito disagrees, or TOTP is off: 404
        expect(
          await run(allowed, [role], { mfaEnabled: true, groups: [] }),
          `${k} ${role} revoked`,
        ).toBe('not_found');
        expect(
          await run(allowed, [role], { mfaEnabled: false, groups: [role] }),
          `${k} ${role} no MFA`,
        ).toBe('not_found');
      }
    }
  });

  it('[NFR-034] mutations require If-Match and document 409; creates require Idempotency-Key; reads take neither', () => {
    for (const k of [
      'PUT /v1/admin/ai-config',
      'POST /v1/admin/feedback/{userId}/{feedbackId}/resolve',
    ]) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch')),
        k,
      ).toBe(true);
      expect(statuses(k), k).toContain('409');
      expect(statuses(k), k).toContain('400');
    }
    expect(paramRefs('POST /v1/feedback').some((r) => r.endsWith('/IdempotencyKey'))).toBe(true);
    expect(statuses('POST /v1/feedback')).toEqual(
      expect.arrayContaining(['200', '201', '400', '404', '409', '429']),
    );
    expect(statuses('PUT /v1/admin/ai-config')).toEqual(
      expect.arrayContaining(['200', '400', '404', '409', '429']),
    );
    for (const k of contractOps.filter((x) => x.startsWith('GET '))) {
      expect(
        paramRefs(k).some((r) => r.endsWith('/IfMatch') || r.endsWith('/IdempotencyKey')),
        k,
      ).toBe(false);
    }
    // header contracts match the platform patterns
    const header = (name: string): Json =>
      asObj(asObj(components.parameters, 'params')[name], name).schema as Json;
    const idem = header('IdempotencyKey');
    expect(new RegExp(String(idem.pattern)).test('cross-account-key-0017')).toBe(true);
    expect(idem).toMatchObject({ minLength: 16, maxLength: 64 });
    const ifMatch = new RegExp(String(header('IfMatch').pattern));
    expect(ifMatch.test('"v0"')).toBe(true);
    expect(ifMatch.test('v0')).toBe(false);
    // the routes read them through the shared helpers
    expect(readSource('services/api/src/admin/ai-config.ts')).toContain('expectedVersion(');
    expect(readSource('services/api/src/feedback/routes/create.ts')).toContain('idempotencyKeyOf(');
  });

  it('[NFR-032] ETag on reads and writes of versioned resources; the page answer is not cached; the replay is a 200', () => {
    for (const [k, status] of [
      ['GET /v1/admin/ai-config', '200'],
      ['PUT /v1/admin/ai-config', '200'],
      ['GET /v1/admin/feedback/{userId}/{feedbackId}', '200'],
      ['POST /v1/admin/feedback/{userId}/{feedbackId}/resolve', '200'],
    ] as const) {
      const ok = asObj(asObj(operation(k).responses, k)[status], status);
      expect(JSON.stringify(ok.headers), k).toContain('ETag');
    }
    expect(
      String(operation('GET /v1/admin/feedback/{userId}/{feedbackId}/page').description),
    ).toContain('`Cache-Control: no-store`');
    expect(
      String(
        asObj(asObj(operation('GET /v1/me/import-allowance').responses, 'r')['200'], '200')
          .description,
      ),
    ).toContain('no-store');
    expect(readSource('services/api/src/imports/routes/allowance.ts')).toContain(
      'NO_STORE_HEADERS',
    );
    expect(readSource('services/api/src/feedback/routes/page.ts')).toMatch(/no-store/i);
    expect(readSource('services/api/src/feedback/routes/create.ts')).toContain(
      'json(200, result.response',
    );
    expect(readSource('services/api/src/feedback/routes/create.ts')).toContain(
      'json(201, result.response',
    );
  });

  it('[FR-212] the page route is `support` only, valid 60 s, and its refusals are the documented 404 reasons', () => {
    const k = 'GET /v1/admin/feedback/{userId}/{feedbackId}/page';
    expect(staffRolesOf(k)).toEqual(['support']);
    expect(String(operation(k).description)).toContain('valid 60 s');
    expect(FEEDBACK_LIMITS.pageUrlSeconds).toBe(60);
    for (const r of ['no_page_permission', 'page_permission_ended', 'page_unavailable']) {
      expect(String(operation(k).description), r).toContain(r);
    }
    expect(
      String(
        asObj(components.responses, 'r').NotFound &&
          JSON.stringify(asObj(components.responses, 'r').NotFound),
      ),
    ).toContain('rules editor reading another category');
    expect(String(operation('GET /v1/admin/feedback').description)).toContain('`rules-editor`');
    expect(FEEDBACK_LIMITS.permissionDays).toBe(30);
    expect(
      String(operation('GET /v1/admin/feedback/{userId}/{feedbackId}/page').summary),
    ).toContain('Short-lived');
    expect(
      String(operation('POST /v1/admin/feedback/{userId}/{feedbackId}/resolve').summary),
    ).toContain('12 months');
    expect(FEEDBACK_LIMITS.retentionDays).toBe(365);
  });

  it('[NFR-032] a rules editor alone always reads `rule_error`: the list filter and the detail guard exist in the code', () => {
    const list = readSource('services/api/src/feedback/routes/list.ts');
    expect(list).toMatch(/rule_error/);
    expect(readSource('services/api/src/feedback/routes/get.ts')).toContain(
      "item.category !== 'rule_error'",
    );
  });

  it('[NFR-032] path parameters of the contract are declared at the right level for every path with braces', () => {
    for (const [path, item] of Object.entries(paths)) {
      const pathLevel = (asObj(item, path).parameters as Json[] | undefined) ?? [];
      for (const [method, op] of Object.entries(asObj(item, path)).filter(([m]) =>
        METHODS.includes(m),
      )) {
        const declared = [
          ...pathLevel,
          ...(((op as Json).parameters as Json[] | undefined) ?? []),
        ].map((p) => String(p.$ref).replace(/^.*\//, ''));
        for (const m of path.matchAll(/\{(\w+)\}/g)) {
          expect(declared, `${method} ${path} {${m[1]}}`).toContain(
            `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}`,
          );
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Cross-account registry
// ---------------------------------------------------------------------------------------------------------------

describe('cross-account registry of slice 008 [NFR-010] [NFR-013] [NFR-032] [US-050] [US-072]', () => {
  const owner: OwnerIds = {
    ownerId: SUB,
    resourceIds: {
      importId: '01HWWWWWWWWWWWWWWWWWWWWWWW',
      proposalId: '01HTTTTTTTTTTTTTTTTTTTTTTT',
      feedbackId: '01HSSSSSSSSSSSSSSSSSSSSSSS',
    },
  };
  const FOREIGN_REPORT = 'POST /v1/feedback?importRef=foreign';
  const report = crossAccountRegistry.find((e) => e.routeKey === FOREIGN_REPORT);

  it('[NFR-010] the shipped registry and the reference entries are valid', () => {
    expect(() => assertRegistryValid(crossAccountRegistry)).not.toThrow();
    expect(() =>
      assertForeignReferencesValid(foreignReferenceRegistry, listIsolationRegistry),
    ).not.toThrow();
    // no entry of 008 slipped into the list isolation or the 006 reference registries
    for (const e of [...listIsolationRegistry, ...foreignReferenceRegistry]) {
      expect(e.routeKey).not.toMatch(
        /\/v1\/(feedback|admin\/feedback|admin\/ai-config|me\/import-allowance)/,
      );
    }
  });

  it("[NFR-010] user B's report naming user A's import answers 404, from the ownership check (valid body, valid key)", () => {
    expect(report).toBeDefined();
    expect(report!.expectedStatus).toBe(404);
    const req = report!.buildRequest(owner);
    expect(`${req.method} ${req.path}`).toBe('POST /v1/feedback');
    expect(req.headers?.['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(req.body).toMatchObject({
      category: 'extraction_problem',
      importRef: { importId: owner.resourceIds.importId, proposalId: owner.resourceIds.proposalId },
    });
    // ids of user A are in the body and the body is valid for the Zod schema
    const valid = report!.buildRequest({
      ownerId: SUB,
      resourceIds: { importId: ID, proposalId: ID2 },
    });
    expect(FeedbackCreateSchema.safeParse(valid.body).success).toBe(true);
    // idempotency keys are distinct across the whole registry (no replay across entries)
    const keys = crossAccountRegistry
      .map((e) => e.buildRequest(owner).headers?.['idempotency-key'])
      .filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('[NFR-010] the code checks the ownership of the import before anything else is read or written', () => {
    const src = readSource('services/api/src/feedback/import-ref.ts');
    expect(src).toMatch(/NotFoundError/);
    // the owner is the token `sub`: the import is read under the caller's own partition
    expect(src).toMatch(/sub/);
    expect(String(JSON.stringify(asObj(components.responses, 'r').NotFound))).toContain(
      'another user',
    );
  });

  it('[NFR-010] the allowance is self-only: no path or query input, read from the token `sub`', () => {
    expect(selfOnlyRoutes).toContain('GET /v1/me/import-allowance');
    expect(crossAccountRegistry.map((e) => e.routeKey)).not.toContain(
      'GET /v1/me/import-allowance',
    );
    expect(operation('GET /v1/me/import-allowance').parameters).toBeUndefined();
    const src = readSource('services/api/src/imports/routes/allowance.ts');
    expect(src).toContain('readAllowanceInputs(auth.sub, now)');
    expect(src).toContain('schemas: {}');
    // `POST /v1/feedback` is not self-only: its one foreign reference is the entry above
    expect(selfOnlyRoutes).not.toContain('POST /v1/feedback');
  });

  it('[NFR-013] the 6 staff routes are listed once, equal the contract staff operations, with valid well-formed requests', () => {
    expect(staffRoutes008.map((e) => e.routeKey).sort()).toEqual(
      contractOps.filter((k) => k.split(' ')[1]!.startsWith('/v1/admin/')),
    );
    expect(new Set(staffRoutes008.map((e) => e.routeKey)).size).toBe(6);
    for (const e of staffRoutes008) {
      const req = e.buildRequest(owner);
      expect(req.path, e.routeKey).not.toContain('undefined');
      expect(
        `${req.method} ${req.path.replace(SUB, '{userId}').replace(owner.resourceIds.feedbackId!, '{feedbackId}')}`,
      ).toBe(
        e.routeKey.replace(
          /\/admin\/feedback\/\{userId\}\/\{feedbackId\}/,
          '/admin/feedback/{userId}/{feedbackId}',
        ),
      );
      const needsIfMatch = [
        'PUT /v1/admin/ai-config',
        'POST /v1/admin/feedback/{userId}/{feedbackId}/resolve',
      ].includes(e.routeKey);
      expect(req.headers?.['if-match'] !== undefined, e.routeKey).toBe(needsIfMatch);
    }
    // the PUT body is valid for the Zod schema, so a 404 never hides a 400
    const put = staffRoutes008
      .find((e) => e.routeKey === 'PUT /v1/admin/ai-config')!
      .buildRequest(owner);
    expect(AiConfigUpdateSchema.safeParse(put.body).success).toBe(true);
    // the admin routes of 008 are not in the 002 non-staff list (that test keeps the 002 contract list exact)
    expect(
      contractOps
        .filter((k) => k.includes(' /v1/admin/'))
        .every((k) => staffRoutes008.some((e) => e.routeKey === k)),
    ).toBe(true);
  });

  it('[NFR-013] a role never opens a route outside its contract roles: the denied roles of every route are computed from the contract', () => {
    const all = ['support', 'rules-editor', 'admin'];
    const denied = Object.fromEntries(
      staffRoutes008.map((e) => [
        e.routeKey,
        all.filter((r) => !(e.roles as readonly string[]).includes(r)),
      ]),
    );
    expect(denied['GET /v1/admin/ai-config']).toEqual(['support', 'rules-editor']);
    expect(denied['PUT /v1/admin/ai-config']).toEqual(['support', 'rules-editor']);
    expect(denied['GET /v1/admin/feedback/{userId}/{feedbackId}/page']).toEqual([
      'rules-editor',
      'admin',
    ]);
    expect(denied['POST /v1/admin/feedback/{userId}/{feedbackId}/resolve']).toEqual([
      'rules-editor',
    ]);
    expect(denied['GET /v1/admin/feedback']).toEqual([]);
    expect(denied['GET /v1/admin/feedback/{userId}/{feedbackId}']).toEqual([]);
  });
});
