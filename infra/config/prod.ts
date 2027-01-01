// prod environment (plan "Configuration" table, data-model §13). [PFR-002] [PFR-004] [NFR-031]
import { RemovalPolicy } from 'aws-cdk-lib';
import {
  AI_ALLOWED_MODELS,
  AI_EEA_REGIONS,
  PUBLIC_RULES_THROTTLE,
  RULES_CATALOG_CACHE_MS,
  RULES_PACK_ID,
  RULES_STALENESS_CRON,
  RULES_STALENESS_TIME_ZONE,
  TRAVEL_BATCH_SIZE,
  TRAVEL_BATCH_WINDOW_SECONDS,
  TRAVEL_FANOUT_BUDGET_SECONDS,
  TRAVEL_FANOUT_CHUNK_TRIPS,
} from './shared.ts';
import type { EnvConfig } from './types.ts';

const MAIN_MAX = { maxRead: 2000, maxWrite: 1000 } as const;
const AUDIT_MAX = { maxRead: 500, maxWrite: 500 } as const;

export const prodConfig: EnvConfig = {
  envName: 'prod',
  cdkQualifier: 'tphprod',
  stackPrefix: 'TruffePetHealth-Prod',
  // ADR-0014: prod always has its own hostnames and DKIM-signed mail. `-c allowNoDomain=true`
  // overrides it for an early, non-public smoke synth/deploy.
  requireDomain: true,
  subdomains: { web: 'app', api: 'api', mail: '' },
  // alarmEmail: unknown yet (`-c alarmEmail=` or set it here).
  budgetUsd: 60,
  accountBudgetUsd: 80,
  removalPolicy: RemovalPolicy.RETAIN,
  pitr: { enabled: true, recoveryPeriodInDays: 35 },
  deletionProtection: true,
  autoDeleteObjects: false,
  dynamo: {
    billing: 'onDemand',
    // Runaway-cost guards, about 10x the expected peak (data-model §13).
    main: { base: MAIN_MAX, gsi1: MAIN_MAX, gsi2: MAIN_MAX },
    audit: { base: AUDIT_MAX, gsi1: AUDIT_MAX, gsi2: AUDIT_MAX },
  },
  logRetentionDays: 30,
  apiThrottle: { rateLimit: 50, burstLimit: 100 },
  malwareScan: {
    architecture: 'arm64',
    memoryMb: 3008,
    ephemeralStorageMb: 2048,
    maxConcurrency: 5,
    updateSchedule: 'rate(6 hours)',
    selftest: false,
  },
  extraCorsOrigins: [],
  hstsPreload: true,
  allowClockOverride: false,
  notifications: { sesSendRatePerSecond: 10, sweepGroupsPerSecond: 20 },
  ai: {
    eeaRegions: AI_EEA_REGIONS,
    allowedModels: AI_ALLOWED_MODELS,
    defaultModelId: 'eu.amazon.nova-lite-v1:0',
    // CD-3: raised from 10,000,000 so the guard stays >= 1.25 x the cap maximum (owner confirms before the first prod deploy).
    spendGuardMicroUsd: 25_000_000,
    spendCapDefaultMicroUsd: 10_000_000,
    spendCapMaxMicroUsd: 20_000_000,
  },
  rules: {
    packId: RULES_PACK_ID,
    stalenessSchedule: {
      enabled: true,
      cron: RULES_STALENESS_CRON,
      timeZone: RULES_STALENESS_TIME_ZONE,
    },
    catalogCacheMs: RULES_CATALOG_CACHE_MS,
  },
  api: { publicRulesThrottle: PUBLIC_RULES_THROTTLE },
  travel: {
    reevaluator: {
      enabled: true,
      batchSize: TRAVEL_BATCH_SIZE,
      batchWindowSeconds: TRAVEL_BATCH_WINDOW_SECONDS,
    },
    fanout: {
      mode: 'self-invoke',
      chunkTrips: TRAVEL_FANOUT_CHUNK_TRIPS,
      budgetSeconds: TRAVEL_FANOUT_BUDGET_SECONDS,
    },
    alarms: { enabled: false },
    dailyRefresh: { enabled: false },
  },
  imports: {
    // No extractor-mode parameter in prod: the extractor is forced to amazon-bedrock (D17).
    monthlyImportQuota: 20,
    pageConcurrency: 3,
    workerMemoryMb: 512,
  },
  // 011 CD-2: health summary PDF ON (owner 2027-01-01).
  reports: {
    enabled: true,
    rateLimitPerHour: 20,
    routeThrottle: { rateLimit: 0.25, burstLimit: 2 },
  },
  // 011 CD-1: metrics aggregator ON (owner 2027-01-01).
  metrics: { aggregator: { enabled: true, batchSize: 100, batchWindowSeconds: 60 } },
  // 011 CD-6: every launch alarm OFF (owner decides at the end of the project, OA-8).
  alarms: {
    aiFailureRate: { enabled: false },
    aiSpend80: { enabled: false },
    sesReputation: { enabled: false },
    tripReevaluator: { enabled: false },
    docProcessorThrottle: { enabled: false },
    doseChain: { enabled: false },
    rulesStaleness: { enabled: false },
    metricsAggregator: { enabled: false },
  },
};
