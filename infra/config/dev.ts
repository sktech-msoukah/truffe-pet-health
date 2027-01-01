// dev environment (plan "Configuration" table, data-model §13). [PFR-002] [NFR-031]
import { RemovalPolicy } from 'aws-cdk-lib';
import {
  AI_EEA_REGIONS,
  DEV_AI_ALLOWED_MODELS,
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

export const devConfig: EnvConfig = {
  envName: 'dev',
  cdkQualifier: 'tphdev',
  stackPrefix: 'TruffePetHealth-Dev',
  requireDomain: false,
  subdomains: { web: 'dev', api: 'api.dev', mail: 'dev' },
  // fallbackFromEmail: unknown yet (`-c fallbackFromEmail=` or set it here).
  emailAllowList: [],
  // alarmEmail: unknown yet (`-c alarmEmail=` or set it here).
  budgetUsd: 20,
  removalPolicy: RemovalPolicy.DESTROY,
  pitr: { enabled: false },
  deletionProtection: false,
  autoDeleteObjects: true,
  dynamo: {
    billing: 'provisioned',
    // Total 25 RCU / 25 WCU: the account-wide always-free tier (data-model §13).
    main: {
      base: { read: 11, write: 8 },
      gsi1: { read: 6, write: 5 },
      gsi2: { read: 3, write: 3 },
    },
    audit: {
      base: { read: 2, write: 3 },
      gsi1: { read: 1, write: 3 },
      gsi2: { read: 2, write: 3 },
    },
  },
  logRetentionDays: 30,
  apiThrottle: { rateLimit: 10, burstLimit: 20 },
  malwareScan: {
    architecture: 'arm64',
    memoryMb: 3008,
    ephemeralStorageMb: 2048,
    maxConcurrency: 2,
    updateSchedule: 'rate(6 hours)',
    selftest: true,
  },
  extraCorsOrigins: ['http://localhost:5173'],
  hstsPreload: false,
  allowClockOverride: true,
  notifications: { sesSendRatePerSecond: 1, sweepGroupsPerSecond: 1 },
  ai: {
    eeaRegions: AI_EEA_REGIONS,
    allowedModels: DEV_AI_ALLOWED_MODELS,
    defaultModelId: 'eu.amazon.nova-lite-v1:0',
    spendGuardMicroUsd: 250_000,
    spendCapDefaultMicroUsd: 200_000,
    spendCapMaxMicroUsd: 200_000,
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
    extractorModeParameter: '/truffe-pet-health/dev/imports/extractor-mode',
    monthlyImportQuota: 500,
    pageConcurrency: 2,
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
  // 011 CD-6: every launch alarm OFF (owner decides at the end of the project).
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
