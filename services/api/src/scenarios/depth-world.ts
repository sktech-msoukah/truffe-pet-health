// Test fixture (not a test file) of the 008 depth suites T028 [US-050] [US-067] [US-072] [FR-148] [FR-149] [FR-196] [FR-197]
// [FR-198] [FR-212]. It builds on the 007 scenario world (`imports/scenarios/world.ts`): ONE in-memory table and ONE in-memory
// bucket behind the mocked DocumentClient and S3 client, the injected clock, the recorded Lambda invokers. On top of it:
//   - the deploy environment (`AI_ALLOWED_MODELS`, `AI_DEFAULTS`, `APP_ENV`, audit table, user pool) as the CDK sets it;
//   - Cognito (staff guard, support actions) and SSM (cursor key) mocked with `aws-sdk-client-mock`;
//   - drivers of `api-admin` and `api-feedback` through the REAL platform chain and routers (staff guard included);
//   - a billing extractor: the committed fake extractor with processor `amazon-bedrock` and scripted token usage, so the
//     spend and the pins are exercised without any Bedrock call. Prices make 1 input token cost 1 micro-USD.
// Nothing here talks to AWS.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- untyped response bodies and in-memory table rows of the scenario helpers */
import {
  AdminGetUserCommand,
  AdminListGroupsForUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient } from 'aws-sdk-client-mock';
import { resetAiConfigCache } from '../ai-config/read.ts';
import { handler as adminHandler } from '../admin/handler.ts';
import { handler as feedbackHandler } from '../feedback/handler.ts';
import { setFeedbackClock } from '../feedback/common.ts';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import {
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { clearStaffCache } from '../platform/middleware/staff-guard.ts';
import { FakePageExtractor } from '../imports/ai/fake.ts';
import type {
  ExtractContext,
  ExtractPageInput,
  ExtractionResult,
  PageExtractor,
} from '../imports/ai/extractor.ts';
import { SUB, type ApiResult, type World } from '../imports/scenarios/world.ts';

export const NOVA_LITE = 'eu.amazon.nova-lite-v1:0';
export const NOVA_2 = 'eu.amazon.nova-2-lite-v1:0';
export const HAIKU = 'eu.anthropic.claude-haiku-4-5-20251001-v1:0';

/** The owner of the imports (the world user) and two staff accounts. */
export const OWNER = SUB;
export const STAFF_A = '11111111-1111-4111-8111-111111111111';
export const STAFF_B = '22222222-2222-4222-8222-222222222222';
export const OWNER_EMAIL = 'owner@example.org';

const BENCH = { reportRef: 'docs/quality/bench.md', passedOn: '2026-12-20', synthetic: true };
/** 1 input token = 1 micro-USD (1,000,000 micro-USD per 1M tokens), output free. */
const PRICES = { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 };

const model = (modelId: string, withBenchmark: boolean) => ({
  modelId,
  label: modelId.split('.')[1],
  foundationModelId: modelId.replace(/^eu\./, ''),
  prices: PRICES,
  supportsCachePoint: false,
  toolChoice: 'any',
  ...(withBenchmark && { benchmark: BENCH }),
});

export const ALL_MODELS = [model(NOVA_LITE, true), model(NOVA_2, true), model(HAIKU, false)];

export interface DeployOptions {
  models?: unknown[];
  quota?: number;
  capMicroUsd?: number;
  capMaxMicroUsd?: number;
  fileLimits?: { maxFiles: number; maxPages: number };
}

/** The Lambda environment the CDK emits (`AI_DEFAULTS`, `AI_ALLOWED_MODELS`, `APP_ENV`). */
export const deployEnv = (o: DeployOptions = {}): Record<string, string> => ({
  APP_ENV: 'dev',
  AI_ALLOWED_MODELS: JSON.stringify(o.models ?? ALL_MODELS),
  AI_DEFAULTS: JSON.stringify({
    defaultModelId: NOVA_LITE,
    monthlyImportQuota: o.quota ?? 20,
    spendCapMicroUsd: o.capMicroUsd ?? 100_000,
    spendCapMaxMicroUsd: o.capMaxMicroUsd ?? 200_000,
    fileLimits: o.fileLimits ?? { maxFiles: 10, maxPages: 30 },
  }),
});

const ENV_KEYS = [
  'APP_ENV',
  'AI_ALLOWED_MODELS',
  'AI_DEFAULTS',
  'AUDIT_TABLE_NAME',
  'USER_POOL_ID',
  'WEB_CLIENT_ID',
] as const;
let saved: Record<string, string | undefined> = {};

/** Sets the deploy environment; `restoreEnv` puts the previous values back. Call after `createWorld`. */
export function applyEnv(o: DeployOptions = {}): void {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  setEnv(o);
  process.env.AUDIT_TABLE_NAME = 'audit';
  process.env.USER_POOL_ID = 'eu-west-1_Pool';
  process.env.WEB_CLIENT_ID = 'webclient';
}

/** A new deploy (the models list or the defaults change): the Lambda environment is replaced. */
export function setEnv(o: DeployOptions = {}): void {
  Object.assign(process.env, deployEnv(o));
  resetAiConfigCache();
}

export function restoreEnv(): void {
  for (const k of ENV_KEYS) {
    const v = saved[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetAiConfigCache();
}

// ---------------------------------------------------------------------------
// Cognito and SSM
// ---------------------------------------------------------------------------

export const cognito = mockClient(CognitoIdentityProviderClient);
export const ssm = mockClient(SSMClient);

/** Groups of the staff accounts by sub (the live Cognito groups, checked by the staff guard on every call). */
export const groupsOf: Record<string, string[]> = {};

export function installStaff(): void {
  for (const k of Object.keys(groupsOf)) delete groupsOf[k];
  groupsOf[STAFF_A] = ['support'];
  groupsOf[STAFF_B] = ['admin'];
  clearStaffCache();
  resetCursorKeyCache();
  cognito.reset();
  cognito.on(AdminGetUserCommand).callsFake((input: { Username?: string }) => ({
    Username: input.Username,
    Enabled: true,
    UserStatus: 'CONFIRMED',
    UserCreateDate: new Date('2026-01-02T03:04:05.000Z'),
    UserMFASettingList: ['SOFTWARE_TOKEN_MFA'],
    UserAttributes: [
      { Name: 'sub', Value: input.Username ?? '' },
      { Name: 'email', Value: input.Username === OWNER ? OWNER_EMAIL : 'staff@example.org' },
    ],
  }));
  cognito.on(AdminListGroupsForUserCommand).callsFake((input: { Username?: string }) => ({
    Groups: (groupsOf[input.Username ?? ''] ?? []).map((g) => ({ GroupName: g })),
  }));
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
}

/** Keeps the feedback routes on the world clock. */
export const bindFeedbackClock = (world: World): void => {
  setFeedbackClock(() => world.clock.now);
};
export const unbindFeedbackClock = (): void => {
  setFeedbackClock(undefined);
};

// ---------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------

export interface StaffCallOptions {
  sub?: string;
  body?: unknown;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  /** Groups carried by the token (default: the live groups of the account). */
  claimGroups?: string[];
}

type Handler = (event: never, context: never) => Promise<unknown>;

async function viaHandler(
  handler: Handler,
  method: string,
  path: string,
  opts: StaffCallOptions,
): Promise<ApiResult> {
  const sub = opts.sub ?? STAFF_A;
  const groups = opts.claimGroups ?? groupsOf[sub] ?? [];
  const res = asStructured(
    await handler(
      jwtEvent({
        method,
        path,
        headers: opts.headers ?? {},
        claims: accessClaims({ sub, 'cognito:groups': `[${groups.join(' ')}]` }),
        ...(opts.query !== undefined && { queryStringParameters: opts.query }),
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }) as never,
      lambdaContext() as never,
    ),
  ) as any;
  const raw = typeof res.body === 'string' ? (res.body as string) : '';
  return {
    statusCode: Number(res.statusCode),
    headers: (res.headers ?? {}) as Record<string, unknown>,
    body: raw === '' ? undefined : (JSON.parse(raw) as unknown),
    raw,
  };
}

/** One request through `api-admin` (staff guard, rate limit, router). */
export const admin = (
  method: string,
  path: string,
  opts: StaffCallOptions = {},
): Promise<ApiResult> => viaHandler(adminHandler, method, path, opts);

/** One request through `api-feedback`; the caller is `opts.sub` (default: the world owner for user routes). */
export const feedback = (
  method: string,
  path: string,
  opts: StaffCallOptions = {},
): Promise<ApiResult> => viaHandler(feedbackHandler, method, path, opts);

export const AI_CONFIG_PATH = '/v1/admin/ai-config';

export interface PutOverrides {
  activeModelId?: string;
  modelSettings?: Record<string, unknown>;
  monthlyImportQuota?: number;
  spendCapUsd?: number;
  fileLimits?: { maxFiles: number; maxPages: number };
  reason?: string;
}

/** The whole editable document at the deploy defaults, with `overrides`. */
export const configBody = (o: PutOverrides = {}): Record<string, unknown> => ({
  activeModelId: NOVA_LITE,
  modelSettings: {},
  monthlyImportQuota: 20,
  spendCapUsd: 0.1,
  fileLimits: { maxFiles: 10, maxPages: 30 },
  reason: 'Depth suite change',
  ...o,
});

/** `PUT /v1/admin/ai-config` as `admin` STAFF_B with `If-Match: "v<version>"`. */
export const putConfig = (
  version: number,
  overrides: PutOverrides = {},
  sub = STAFF_B,
): Promise<ApiResult> =>
  admin('PUT', AI_CONFIG_PATH, {
    sub,
    body: configBody(overrides),
    headers: { 'if-match': `"v${String(version)}"` },
  });

export const getConfig = (sub = STAFF_B): Promise<ApiResult> =>
  admin('GET', AI_CONFIG_PATH, { sub });

/** Audit entries of the (shared in-memory) table with `action`. */
export const auditEntries = (world: World, action?: string): Record<string, any>[] =>
  [...world.table.rows.values()].filter(
    (r) =>
      String(r.PK).startsWith('AUDIT#') && (action === undefined || (r as any).action === action),
  ) as Record<string, any>[];

// ---------------------------------------------------------------------------
// Billing extractor
// ---------------------------------------------------------------------------

export interface BillingExtractor extends PageExtractor {
  contexts: ExtractContext[];
  /** Input tokens billed per page (1 token = 1 micro-USD with the test prices). */
  tokensPerPage: number;
}

/** The committed fake extraction with processor `amazon-bedrock` and `tokensPerPage` input tokens (a billed page). */
export function billingExtractor(tokensPerPage: number): BillingExtractor {
  const inner = new FakePageExtractor();
  const out: BillingExtractor = {
    processor: 'amazon-bedrock',
    contexts: [],
    tokensPerPage,
    async extractPage(input: ExtractPageInput, context: ExtractContext): Promise<ExtractionResult> {
      out.contexts.push({ ...context });
      const result = await inner.extractPage(input, context);
      return { ...result, usage: { inputTokens: out.tokensPerPage, outputTokens: 0 } };
    },
  };
  return out;
}

/** The worker environment (`AI_ALLOWED_MODELS` with prices), like the CDK sets it on `import-worker`. */
export const workerEnv = (): NodeJS.ProcessEnv => ({
  APP_ENV: 'dev',
  AI_ALLOWED_MODELS: process.env.AI_ALLOWED_MODELS,
  AI_DEFAULTS: process.env.AI_DEFAULTS,
});
