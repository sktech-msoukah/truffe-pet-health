// Zod schemas of the infra configuration (plan "Configuration (`infra/config`)", infra-only).
// [PFR-002] [PFR-004] [NFR-031]. The TypeScript types are inferred in `types.ts`.
import { RemovalPolicy } from 'aws-cdk-lib';
import { z } from 'zod';

/** Account-wide free tier of provisioned DynamoDB capacity, shared by dev and prod (ADR-0016). */
export const FREE_TIER_PROVISIONED_UNITS = 25;

export const ENV_NAMES = ['dev', 'prod'] as const;
export const envNameSchema = z.enum(ENV_NAMES);

export const awsAccountSchema = z.string().regex(/^\d{12}$/, 'must be a 12-digit AWS account id');
export const awsRegionSchema = z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, 'must be an AWS region');
export const domainNameSchema = z
  .string()
  .regex(
    /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    'must be a lower-case DNS name such as example.org',
  );
export const hostedZoneIdSchema = z
  .string()
  .regex(/^Z[A-Z0-9]{1,31}$/, 'must be a Route 53 hosted zone id such as Z0123456789ABC');
/** Subdomain label(s) placed before the domain; '' means the domain itself (apex). */
export const subdomainSchema = z
  .string()
  .regex(/^([a-z0-9-]+(\.[a-z0-9-]+)*)?$/, 'must be DNS labels such as api.dev, or empty');

export const domainSchema = z.strictObject({
  name: domainNameSchema,
  hostedZoneId: hostedZoneIdSchema,
});

export const sharedConfigSchema = z.strictObject({
  project: z.literal('truffe-pet-health'),
  account: awsAccountSchema.optional(),
  region: awsRegionSchema,
  domain: domainSchema.optional(),
  dmarcReportAddress: z.email().optional(),
  githubOwner: z.string().min(1),
  repo: z.string().min(1),
});

const capacityUnitsSchema = z.strictObject({
  read: z.int().positive(),
  write: z.int().positive(),
});

const maxRequestUnitsSchema = z.strictObject({
  maxRead: z.int().positive(),
  maxWrite: z.int().positive(),
});

const provisionedTableSchema = z.strictObject({
  base: capacityUnitsSchema,
  gsi1: capacityUnitsSchema,
  gsi2: capacityUnitsSchema,
});

const onDemandTableSchema = z.strictObject({
  base: maxRequestUnitsSchema,
  gsi1: maxRequestUnitsSchema,
  gsi2: maxRequestUnitsSchema,
});

type ProvisionedTable = z.infer<typeof provisionedTableSchema>;

function totalUnits(tables: readonly ProvisionedTable[], kind: 'read' | 'write'): number {
  return tables.reduce((sum, t) => sum + t.base[kind] + t.gsi1[kind] + t.gsi2[kind], 0);
}

/** data-model §13: dev fixed provisioned (no auto scaling), prod on-demand with max throughput. */
export const dynamoConfigSchema = z.discriminatedUnion('billing', [
  z
    .strictObject({
      billing: z.literal('provisioned'),
      main: provisionedTableSchema,
      audit: provisionedTableSchema,
    })
    .superRefine((value, ctx) => {
      for (const kind of ['read', 'write'] as const) {
        const total = totalUnits([value.main, value.audit], kind);
        if (total > FREE_TIER_PROVISIONED_UNITS) {
          ctx.addIssue({
            code: 'custom',
            message: `[NFR-031] provisioned ${kind} capacity totals ${String(total)} units, above the ${String(FREE_TIER_PROVISIONED_UNITS)}-unit free tier (data-model §13)`,
          });
        }
      }
    }),
  z.strictObject({
    billing: z.literal('onDemand'),
    main: onDemandTableSchema,
    audit: onDemandTableSchema,
  }),
]);

export const pitrSchema = z.discriminatedUnion('enabled', [
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({ enabled: z.literal(true), recoveryPeriodInDays: z.int().min(1).max(35) }),
]);

/** Prices in integer micro-USD per 1M tokens (007 R-05): cost = ceil(sum(tokens * price) / 1e6). */
const aiPricesSchema = z.strictObject({
  input: z.int().nonnegative(),
  output: z.int().nonnegative(),
  cacheRead: z.int().nonnegative(),
  cacheWrite: z.int().nonnegative(),
});

/**
 * One allowed Bedrock model (007 plan "Configuration"): an `eu.` inference profile and its foundation model.
 * Source of the `import-worker` Bedrock IAM statements and of `AI_ALLOWED_MODELS` (R-10, NFR-027).
 */
export const aiBenchmarkSchema = z.strictObject({
  /** Repository path of the NFR-026 report that approves the model (CL-10). */
  reportRef: z.string().min(1),
  /** Date the benchmark passed, YYYY-MM-DD. */
  passedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a YYYY-MM-DD date'),
  /** True for a dev-only stand-in record; the prod validator refuses it (CL-10). */
  synthetic: z.boolean(),
});

export const aiModelSchema = z.strictObject({
  modelId: z.string().regex(/^eu\.[a-z0-9][a-z0-9.-]*:\d+$/, 'must be an eu. inference profile id'),
  foundationModelId: z.string().regex(/^[a-z0-9][a-z0-9.-]*:\d+$/, 'must be a foundation model id'),
  prices: aiPricesSchema,
  supportsCachePoint: z.boolean(),
  toolChoice: z.enum(['tool', 'any']),
  /** Recorded NFR-026 pass (CL-10). Absent = the model cannot be activated by the admin. */
  benchmark: aiBenchmarkSchema.optional(),
});

/**
 * EEA regions that may serve an `eu.` inference profile (SEC-007-01, NFR-017). A closed list: `eu-*` would also match
 * eu-west-2 (London) and eu-central-2 (Zurich), which are outside the EEA.
 */
export const EEA_BEDROCK_REGIONS = [
  'eu-central-1',
  'eu-north-1',
  'eu-south-1',
  'eu-south-2',
  'eu-west-1',
  'eu-west-3',
] as const;

/** Region classification of 008 CL-10 / NFR-017: every `eu-*` region of the closed EEA list classifies `eu`. */
export function classifyRegion(region: string): 'eu' | 'other' {
  return (EEA_BEDROCK_REGIONS as readonly string[]).includes(region) && region.startsWith('eu-')
    ? 'eu'
    : 'other';
}

export const aiConfigSchema = z
  .strictObject({
    eeaRegions: z
      .array(
        z.enum(EEA_BEDROCK_REGIONS, { error: '[NFR-017] ai.eeaRegions must be EEA regions only' }),
      )
      .min(1)
      .refine(
        (r) => new Set(r).size === r.length,
        '[NFR-017] ai.eeaRegions must not repeat a region',
      )
      .readonly(),
    allowedModels: z.array(aiModelSchema).min(1).readonly(),
    defaultModelId: z.string().min(1),
    /** Engineering guard on the month's Bedrock spend, integer micro-USD (CD-3). */
    spendGuardMicroUsd: z.int().positive(),
    /** Default of `CONFIG#ai.spendCapMicroUsd` while never saved, integer micro-USD (CL-05). */
    spendCapDefaultMicroUsd: z.int().positive(),
    /** Maximum the admin may set as the monthly cap, integer micro-USD (CL-05, CD-3). */
    spendCapMaxMicroUsd: z.int().positive(),
  })
  .superRefine((value, ctx) => {
    if (value.spendCapDefaultMicroUsd > value.spendCapMaxMicroUsd) {
      ctx.addIssue({
        code: 'custom',
        path: ['spendCapDefaultMicroUsd'],
        message: '[CL-05] ai.spendCapDefaultMicroUsd must be <= ai.spendCapMaxMicroUsd',
      });
    }
    // guard >= 1.25 x capMax, in integers: guard * 4 >= capMax * 5.
    if (value.spendGuardMicroUsd * 4 < value.spendCapMaxMicroUsd * 5) {
      ctx.addIssue({
        code: 'custom',
        path: ['spendGuardMicroUsd'],
        message:
          '[CL-05] ai.spendGuardMicroUsd must be >= 1.25 x ai.spendCapMaxMicroUsd (running imports must finish at the cap)',
      });
    }
    value.eeaRegions.forEach((region, i) => {
      if (classifyRegion(region) !== 'eu') {
        ctx.addIssue({
          code: 'custom',
          path: ['eeaRegions', i],
          message: `[NFR-017] ai.eeaRegions entry ${region} does not classify as eu`,
        });
      }
    });
    if (!value.allowedModels.some((m) => m.modelId === value.defaultModelId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['defaultModelId'],
        message: '[NFR-027] ai.defaultModelId must be one of ai.allowedModels',
      });
    }
  });

/** 007 import pipeline settings (plan "Configuration"). */
export const importsConfigSchema = z.strictObject({
  /** SSM parameter holding the extractor mode; dev only (prod forces `amazon-bedrock`). */
  extractorModeParameter: z.string().min(1).optional(),
  monthlyImportQuota: z.int().positive(),
  pageConcurrency: z.int().min(1).max(5),
  workerMemoryMb: z.int().min(128).max(10240),
});

/**
 * 009 rules engine settings (plan "Configuration", FR-205, CL-14, CD-1). `packId` is the rules pack of the
 * `RULES#<packId>` partition and the env `RULES_PACK_ID` of the rules functions.
 */
export const rulesConfigSchema = z.strictObject({
  packId: z.literal('eu-internal'),
  /** CD-1: one daily EventBridge Scheduler schedule invoking `rules-staleness-job`; `false` = no schedule (FR-205 degrades). */
  stalenessSchedule: z.strictObject({
    enabled: z.boolean(),
    /** EventBridge cron expression (six fields). */
    cron: z.string().regex(/^\S+( \S+){5}$/, 'must be a six-field cron expression'),
    /** IANA time zone of the schedule. */
    timeZone: z.string().min(1),
  }),
  /** CL-14: TTL of the in-container `RulesCatalog` cache, milliseconds (0 = no cache). */
  catalogCacheMs: z
    .int()
    .min(0)
    .max(60_000, '[CL-14] rules.catalogCacheMs must be at most 60,000 ms'),
});

/** 009 API settings (plan "Configuration"): throttle of the public `GET /v1/public/rules` route (CL-15). */
export const apiConfigSchema = z.strictObject({
  publicRulesThrottle: z.strictObject({
    rateLimit: z.int().positive(),
    burstLimit: z.int().positive(),
  }),
});

/**
 * 010 travel settings (plan "Configuration", CD-1, CD-2, CD-3, CD-4). Literal `false` refuses `true` until the
 * owner approves the cost item. `fanout.mode` accepts `self-invoke` only: `sqs` is refused in 010.
 */
export const travelConfigSchema = z.strictObject({
  reevaluator: z.strictObject({
    /** CD-1: `false` = no stream event source mapping synthesised for `trip-reevaluator`. */
    enabled: z.boolean(),
    batchSize: z.int().min(1).max(100, '[CD-1] travel.reevaluator.batchSize must be 1 to 100'),
    batchWindowSeconds: z
      .int()
      .min(0)
      .max(60, '[CD-1] travel.reevaluator.batchWindowSeconds must be 0 to 60'),
  }),
  fanout: z.strictObject({
    /** CD-2: asynchronous self-invoked chain only; the SQS fan-out is not available in 010. */
    mode: z.literal('self-invoke', {
      error: '[CD-2] travel.fanout.mode must be self-invoke (sqs is refused in 010)',
    }),
    chunkTrips: z.int().min(10).max(500, '[CD-2] travel.fanout.chunkTrips must be 10 to 500'),
    budgetSeconds: z
      .int()
      .min(30)
      .max(270, '[CD-2] travel.fanout.budgetSeconds must be 30 to 270 (Lambda timeout margin)'),
  }),
  /** CD-3: no alarm is synthesised; `true` is refused until the owner approves the alarm cost. */
  alarms: z.strictObject({
    enabled: z.literal(false, {
      error: '[CD-3] travel.alarms.enabled must be false (the alarm cost is not approved)',
    }),
  }),
  /** CD-4: no daily refresh schedule; `true` is refused in 010. */
  dailyRefresh: z.strictObject({
    enabled: z.literal(false, {
      error: '[CD-4] travel.dailyRefresh.enabled must be false (no schedule in 010)',
    }),
  }),
});

/**
 * 011 health summary PDF settings (FR-177 to FR-180, CD-2). `enabled: false` = no `api-reports` route.
 * `rateLimitPerHour` feeds the `summary-pdf-sub` scope (fail closed, CL-26), validator 1-100.
 */
export const reportsConfigSchema = z.strictObject({
  enabled: z.boolean(),
  rateLimitPerHour: z.int().min(1).max(100, '[CL-26] reports.rateLimitPerHour must be 1 to 100'),
  /**
   * S-1: stage route throttle of `POST /v1/pets/{petId}/summary` (CPU-bound render, up to 12 s). Account Lambda
   * concurrency is 10, so rate x 12 s must stay below it: rate 0.1 to 0.5 (at most 6 steady concurrent), burst 1 to 5.
   */
  routeThrottle: z.strictObject({
    rateLimit: z
      .number()
      .min(0.1)
      .max(
        0.5,
        '[S-1] reports.routeThrottle.rateLimit must be 0.1 to 0.5 (12 s render, concurrency 10)',
      ),
    burstLimit: z.int().min(1).max(5, '[S-1] reports.routeThrottle.burstLimit must be 1 to 5'),
  }),
});

/**
 * 011 operations metrics settings (FR-206, CD-1). `aggregator.enabled: false` = no stream event source
 * mapping for `metrics-aggregator`. Validators: batch 1-1000, window 0-300 seconds.
 */
export const metricsConfigSchema = z.strictObject({
  aggregator: z.strictObject({
    enabled: z.boolean(),
    batchSize: z.int().min(1).max(1000, '[CD-1] metrics.aggregator.batchSize must be 1 to 1000'),
    batchWindowSeconds: z
      .int()
      .min(0)
      .max(300, '[CD-1] metrics.aggregator.batchWindowSeconds must be 0 to 300'),
  }),
});

/** The 8 CD-6 alarm names of 011 (plan "Configuration"). Each flag is `false` in the committed config. */
export const LAUNCH_ALARM_NAMES = [
  'aiFailureRate',
  'aiSpend80',
  'sesReputation',
  'tripReevaluator',
  'docProcessorThrottle',
  'doseChain',
  'rulesStaleness',
  'metricsAggregator',
] as const;

/**
 * 011 CD-6 alarm flags (NFR-029). The alarm constructs are built behind these flags; the committed config
 * keeps every flag `false` (owner decides at the end of the project, OA-8). Tests may set `true`.
 */
const alarmFlagSchema = z.strictObject({ enabled: z.boolean() });

export const alarmsConfigSchema = z.strictObject({
  aiFailureRate: alarmFlagSchema,
  aiSpend80: alarmFlagSchema,
  sesReputation: alarmFlagSchema,
  tripReevaluator: alarmFlagSchema,
  docProcessorThrottle: alarmFlagSchema,
  doseChain: alarmFlagSchema,
  rulesStaleness: alarmFlagSchema,
  metricsAggregator: alarmFlagSchema,
});

export const envConfigSchema = z
  .strictObject({
    envName: envNameSchema,
    cdkQualifier: z.string().regex(/^[a-z0-9]{1,10}$/, 'must be 1-10 lower-case alphanumerics'),
    stackPrefix: z.string().regex(/^TruffePetHealth-(Dev|Prod)$/),
    requireDomain: z.boolean(),
    /** Derived host names: `<subdomain>.<domain>` ('' = the domain itself). ADR-0014 §1. */
    subdomains: z.strictObject({
      web: subdomainSchema.min(1),
      api: subdomainSchema.min(1),
      mail: subdomainSchema,
    }),
    fallbackFromEmail: z.email().optional(),
    emailAllowList: z.array(z.string().min(1)).readonly().optional(),
    alarmEmail: z.email().optional(),
    budgetUsd: z.number().positive(),
    accountBudgetUsd: z.number().positive().optional(),
    removalPolicy: z.enum(RemovalPolicy),
    pitr: pitrSchema,
    deletionProtection: z.boolean(),
    autoDeleteObjects: z.boolean(),
    dynamo: dynamoConfigSchema,
    logRetentionDays: z.literal(30),
    apiThrottle: z.strictObject({
      rateLimit: z.int().positive(),
      burstLimit: z.int().positive(),
    }),
    malwareScan: z.strictObject({
      architecture: z.literal('arm64'),
      memoryMb: z.int().min(128).max(10240),
      ephemeralStorageMb: z.int().min(512).max(10240),
      maxConcurrency: z.int().min(2).max(1000),
      updateSchedule: z.string().regex(/^rate\(\d+ (minute|minutes|hour|hours|day|days)\)$/),
      selftest: z.boolean(),
    }),
    /** Extra CORS origins besides the web origin (dev: the local Vite server, plan D8). */
    extraCorsOrigins: z.array(z.url({ protocol: /^https?$/ })).readonly(),
    /** HSTS preload wish; effective only in domain mode (resolved `hstsPreload`). */
    hstsPreload: z.boolean(),
    /**
     * `ALLOW_CLOCK_OVERRIDE` of `account-jobs` (FR-215, 002 T041): dev acceptance may replace the job
     * clock. Never true for prod: the schema refuses it, so a prod synth fails.
     */
    allowClockOverride: z.boolean(),
    /** Bedrock models and spend guard of the 007 import pipeline (NFR-027, CD-1, CD-3). */
    ai: aiConfigSchema,
    /** 007 import pipeline settings. */
    imports: importsConfigSchema,
    /** 009 rules engine settings (FR-205, CL-14, CD-1). */
    rules: rulesConfigSchema,
    /** 009 API settings (CL-15). */
    api: apiConfigSchema,
    /** 010 travel settings (CD-1 to CD-4). */
    travel: travelConfigSchema,
    /** 011 health summary PDF (CD-2). */
    reports: reportsConfigSchema,
    /** 011 operations metrics aggregator (CD-1). */
    metrics: metricsConfigSchema,
    /** 011 CD-6 alarm flags, all `false` in the committed config. */
    alarms: alarmsConfigSchema,
    /** Reminder sweep pacing (004, plan "Configuration"): SES send rate and groups per second. */
    notifications: z
      .object({
        sesSendRatePerSecond: z.number().int().positive(),
        sweepGroupsPerSecond: z.number().int().positive(),
      })
      .readonly(),
  })
  .superRefine((value, ctx) => {
    if (value.envName === 'prod' && value.allowClockOverride) {
      ctx.addIssue({
        code: 'custom',
        path: ['allowClockOverride'],
        message:
          '[FR-215] allowClockOverride must be false for prod (the job clock is never overridable)',
      });
    }
    if (value.envName === 'prod') {
      value.ai.allowedModels.forEach((m, i) => {
        if (m.benchmark?.synthetic === true) {
          ctx.addIssue({
            code: 'custom',
            path: ['ai', 'allowedModels', i, 'benchmark', 'synthetic'],
            message: `[NFR-026] prod refuses a synthetic benchmark record (${m.modelId}); only a real NFR-026 pass approves a model`,
          });
        }
      });
    }
    if (value.envName === 'prod' && value.imports.extractorModeParameter !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['imports', 'extractorModeParameter'],
        message: '[NFR-017] prod has no extractor-mode parameter (prod forces amazon-bedrock)',
      });
    }
  });

export const DOCKER_CACHE_MODES = ['gha'] as const;
export const dockerCacheSchema = z.enum(DOCKER_CACHE_MODES);
