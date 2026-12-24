// dev environment (plan "Configuration" table, data-model §13). [PFR-002] [NFR-031]
import { RemovalPolicy } from 'aws-cdk-lib';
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
};
