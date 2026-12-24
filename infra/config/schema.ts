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
  });

export const DOCKER_CACHE_MODES = ['gha'] as const;
export const dockerCacheSchema = z.enum(DOCKER_CACHE_MODES);
