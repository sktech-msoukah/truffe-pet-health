// cdk-nag acknowledgement registry (plan D19, T019). The ONLY place where cdk-nag findings are
// acknowledged. [PLT-01] [PFR-022] [NFR-013]
//
// cdk-nag 3.x API (plan "Orchestrator amendments", wave 4): `Validations.of(construct)
// .acknowledge({ id: 'AwsSolutions-<rule>[<finding>]', reason })`. cdk-nag checks the resource and
// every ancestor for the acknowledgement, so acknowledging a construct also covers the
// CloudFormation resources below it. Granular rules (IAM4, IAM5) accept `AwsSolutions-IAM4` (every
// finding) or `AwsSolutions-IAM4[Policy::...]` (one finding).
//
// How targets are found (the stacks are built by several tasks in parallel, so most targets do not
// exist yet):
// - each entry names a stack and a construct-path glob RELATIVE to that stack, matched against
//   every construct of the stack (`stack.node.findAll()`), so an entry whose target does not exist
//   yet does nothing;
// - glob syntax: segments separated by `/`; `*` inside a segment matches any characters except `/`
//   (`*Dlq` matches `JobsDlq`); a `**` segment matches zero or more segments;
// - `cfnType` optionally restricts the targets to L1 resources of that CloudFormation type;
// - `when` restricts an entry to some envs and/or to domain or fallback mode.
// Entries without any target are reported as `missing` by `nagSuppressionReport(app)`, so stale
// entries can be found (see infra/test/nag-suppressions.test.ts).
// Timing: `buildApp` calls `registerNagSuppressions`, an Aspect that applies the registry at
// synthesis on the final tree, so constructs added after `buildApp` (tests, probes) are covered.
//
// Rules enforced on the registry (`validateNagRegistry`, run before anything is acknowledged):
// - a reason of at least 20 characters and at least one ADR/NFR/PFR/FR/CF reference;
// - never stack-wide: the path must contain a segment with a literal character, unless `cfnType`
//   restricts it to one resource type;
// - IAM5 always: a literal segment AND a `cfnType` of `AWS::IAM::Policy` or `AWS::IAM::Role`.
//
// Later tasks only add entries to NAG_SUPPRESSIONS (and narrow IAM5 to findings once known).
import { Aspects, CfnResource, Stack, Validations, type App, type IAspect } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';
import type { EnvName, ResolvedConfig } from '../config/index.ts';
import type { AppStacks } from './app-builder.ts';
import type { StackId } from './naming.ts';

/** A cdk-nag AwsSolutions rule id, optionally with one granular finding in brackets. */
export type NagRuleId = `AwsSolutions-${string}`;

export interface NagSuppressionEntry {
  /** Unique, stable key of the entry (kebab-case), used in reports and tests. */
  readonly key: string;
  readonly stack: StackId;
  /** Construct-path glob relative to the stack (see the header). Never empty. */
  readonly path: string;
  /** Restricts the targets to L1 resources of this CloudFormation type. */
  readonly cfnType?: string;
  readonly rules: readonly NagRuleId[];
  /** Why the finding is accepted (at least 20 characters). */
  readonly reason: string;
  /** ADR / NFR / PFR / FR / CF ids (at least one) and optionally `plan D19`. */
  readonly references: readonly string[];
  /** Applies only in these envs / in this mode (omitted: always). */
  readonly when?: { readonly envs?: readonly EnvName[]; readonly domainMode?: boolean };
}

export interface AppliedSuppression {
  readonly entry: NagSuppressionEntry;
  /** Construct paths (absolute) the rules were acknowledged on. */
  readonly paths: readonly string[];
}

export interface NagSuppressionReport {
  readonly applied: readonly AppliedSuppression[];
  /** Entries that apply to this env/mode but matched no construct (stale or not built yet). */
  readonly missing: readonly NagSuppressionEntry[];
  /** Entries excluded by `when` or whose stack does not exist in this mode (EdgeCert). */
  readonly skipped: readonly NagSuppressionEntry[];
}

export class NagRegistryError extends Error {
  public override readonly name = 'NagRegistryError';
}

/** Stacks hosting functions: zip `AppFunction`s (T013) and the ClamAV image function (Data). */
const LAMBDA_STACKS = ['Data', 'Messaging', 'Auth', 'Workflows', 'Api', 'Observability'] as const;
/**
 * Stacks whose permanent functions are image functions (L1 does not apply to them). The Data stack's
 * dev-only zip self-test has its own `data-av-selftest-runtime` entry.
 */
const IMAGE_ONLY_STACKS: readonly StackId[] = ['Data'];

const BASIC_EXECUTION_ROLE: NagRuleId =
  'AwsSolutions-IAM4[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]';

/** Lambda entries shared by every stack that hosts `AppFunction`s (T013). */
function lambdaEntries(stack: (typeof LAMBDA_STACKS)[number]): NagSuppressionEntry[] {
  const prefix = stack.toLowerCase();
  const entries: NagSuppressionEntry[] = [
    {
      key: `${prefix}-lambda-basic-execution-role`,
      stack,
      path: '**/ServiceRole/Resource',
      cfnType: 'AWS::IAM::Role',
      rules: [BASIC_EXECUTION_ROLE],
      reason:
        'Lambda service roles use the AWS managed AWSLambdaBasicExecutionRole (CloudWatch Logs ' +
        'only); every role is capped by the env permissions boundary and has no other managed policy.',
      references: ['plan D19', 'NFR-013', 'PFR-014'],
    },
    {
      key: `${prefix}-lambda-grant-wildcards`,
      stack,
      path: '**/ServiceRole/DefaultPolicy/Resource',
      cfnType: 'AWS::IAM::Policy',
      rules: ['AwsSolutions-IAM5'],
      reason:
        'Function policies come only from CDK grant* calls: wildcards are prefix-scoped (table ' +
        '/index/*, bucket key prefixes, kms GenerateDataKey*/ReEncrypt*) or required by the service ' +
        '(xray:PutTraceSegments/PutTelemetryRecords only accept Resource *, active tracing NFR-029); ' +
        'Scan/PartiQL/* are denied by the invariant tests (T026).',
      references: ['plan D19', 'NFR-013', 'PFR-014'],
    },
  ];
  if (!IMAGE_ONLY_STACKS.includes(stack)) {
    entries.push({
      key: `${prefix}-lambda-runtime`,
      stack,
      path: '**',
      cfnType: 'AWS::Lambda::Function',
      rules: ['AwsSolutions-L1'],
      reason:
        'Functions use the Node.js 22 runtime mandated by the stack standards (aws-stack-standards ' +
        '§4); it is a supported, current LTS runtime, upgraded with the standards.',
      references: ['plan D19', 'PFR-014'],
    });
  }
  return entries;
}

/** The registry (plan D19). Add entries here; never call `acknowledge` elsewhere. */
export const NAG_SUPPRESSIONS: readonly NagSuppressionEntry[] = [
  // --- Foundation (T020) ---------------------------------------------------------------------
  {
    key: 'foundation-alarm-topic-sse',
    stack: 'Foundation',
    path: 'AlarmTopic',
    rules: ['AwsSolutions-SNS2'],
    reason:
      'The alarm topic carries only alarm and budget notifications (no user data); a CMK would ' +
      'need CloudWatch and Budgets key grants.',
    references: ['plan D19', 'PFR-019', 'NFR-009'],
  },

  // --- Data (T021, T022) ---------------------------------------------------------------------
  {
    key: 'data-tables-dev-pitr-off',
    stack: 'Data',
    path: 'Tables/*/Resource',
    cfnType: 'AWS::DynamoDB::Table',
    rules: ['AwsSolutions-DDB3'],
    reason:
      'Dev only: PITR is off to keep the dev footprint free (data-model §13, NFR-031); dev holds no ' +
      'production data. Prod has PITR with a 35-day recovery period (NFR-007). Moved from tables.ts.',
    references: ['plan D19', 'PFR-006', 'NFR-031', 'NFR-007'],
    when: { envs: ['dev'] },
  },
  {
    key: 'data-buckets-no-access-logs',
    stack: 'Data',
    path: 'Buckets/**',
    cfnType: 'AWS::S3::Bucket',
    rules: ['AwsSolutions-S1'],
    reason:
      'No S3 server access-log bucket in the MVP (cost, NFR-031); object access is audited through ' +
      'the application audit table and CloudTrail management events.',
    references: ['plan D19', 'PFR-007', 'NFR-031'],
  },

  // --- Data: malware scan (T036, ADR-0009) ----------------------------------------------------
  {
    key: 'data-av-scanner-role-basic-execution',
    stack: 'Data',
    path: 'MalwareScan/ScannerRole/Resource',
    cfnType: 'AWS::IAM::Role',
    rules: [BASIC_EXECUTION_ROLE],
    reason:
      'The explicitly named scanner role (plan D11) uses the AWS managed AWSLambdaBasicExecutionRole ' +
      '(CloudWatch Logs only), like every other Lambda role; it is capped by the env boundary.',
    references: ['plan D19', 'ADR-0009', 'PFR-009', 'NFR-013'],
  },
  {
    key: 'data-av-scanner-role-grant-wildcards',
    stack: 'Data',
    path: 'MalwareScan/ScannerRole/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: ['AwsSolutions-IAM5'],
    reason:
      'Exact actions only; wildcards are object-key prefixes (documents uploads/* and vault/*, ' +
      'definitions db/*) and xray:PutTraceSegments/PutTelemetryRecords, which only ' +
      'accept Resource * (active tracing, NFR-029).',
    references: ['plan D19', 'ADR-0009', 'PFR-009', 'NFR-013'],
  },
  {
    key: 'data-bucket-notifications-handler-role',
    stack: 'Data',
    path: 'BucketNotificationsHandler*/Role/Resource',
    cfnType: 'AWS::IAM::Role',
    rules: [BASIC_EXECUTION_ROLE],
    reason:
      'CDK-managed singleton handler of the S3 event notifications (uploads/ and vault/ to the scan ' +
      'queue): its AWSLambdaBasicExecutionRole is set by aws-cdk-lib; capped by the env boundary.',
    references: ['plan D19', 'PFR-009', 'NFR-013'],
  },
  {
    key: 'data-scheduler-target-role-invoke',
    stack: 'Data',
    path: 'SchedulerRoleForTarget-*/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: ['AwsSolutions-IAM5'],
    reason:
      'The Scheduler target role of the definitions updater gets lambda:InvokeFunction on the ' +
      'function ARN and its versions/aliases (<arn>:*), generated by grantInvoke; nothing else.',
    references: ['plan D19', 'PFR-010', 'NFR-013'],
  },
  {
    key: 'data-av-selftest-runtime',
    stack: 'Data',
    path: 'MalwareScan/Selftest/**',
    cfnType: 'AWS::Lambda::Function',
    rules: ['AwsSolutions-L1'],
    reason:
      'The dev self-test zip function uses the Node.js 22 runtime mandated by the stack standards ' +
      '(aws-stack-standards §4); a supported, current LTS runtime.',
    references: ['plan D19', 'PFR-011', 'PFR-014'],
    when: { envs: ['dev'] },
  },

  // --- Data / Messaging / Workflows: dead-letter queues --------------------------------------
  ...(['Data', 'Messaging', 'Workflows'] as const).map((stack): NagSuppressionEntry => ({
    key: `${stack.toLowerCase()}-dlq-no-dlq`,
    stack,
    path: '**/*Dlq/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'This queue IS the dead-letter queue (name ends with -dlq); a DLQ of a DLQ adds nothing.',
    references: ['plan D19', 'NFR-029'],
  })),

  // --- Auth (T036...) ------------------------------------------------------------------------
  {
    key: 'auth-user-pool-mfa-optional',
    stack: 'Auth',
    path: 'UserPool',
    rules: ['AwsSolutions-COG2'],
    reason:
      'MFA is optional for pet owners by product decision (FR-013); staff MFA is enforced ' +
      'separately (NFR-013).',
    references: ['plan D19', 'FR-013', 'ADR-0010'],
  },
  {
    // cdk-nag 3.x has no COG3; the Plus-tier finding is COG8.
    key: 'auth-user-pool-no-advanced-security',
    stack: 'Auth',
    path: 'UserPool',
    rules: ['AwsSolutions-COG8'],
    reason:
      'Cognito Essentials plan, not Plus (threat protection, about $0.02/MAU): cost outside the ' +
      'budget; lockout is done by the 001 triggers instead, see ADR-0010.',
    references: ['plan D19', 'ADR-0010', 'NFR-031'],
  },
  {
    key: 'auth-user-pool-password-policy',
    stack: 'Auth',
    path: 'UserPool',
    rules: ['AwsSolutions-COG1'],
    reason:
      'Password policy is the product rule of FR-002 (min 12 characters, one digit, one letter): ' +
      'Cognito cannot require "any letter", so upper/lower/symbols are not required and the letter ' +
      'rule is enforced by the sign-up endpoint and the client (architecture §6.1).',
    references: ['plan D19', 'FR-002', 'PFR-016', 'ADR-0010'],
  },

  // --- Api (T050...) -------------------------------------------------------------------------
  {
    key: 'api-health-route-public',
    stack: 'Api',
    path: '**/GetV1Health',
    rules: ['AwsSolutions-APIG4', 'AwsSolutions-COG4'],
    reason:
      'GET /v1/health is public by spec (PUBLIC_ROUTES); every other route gets the JWT authorizer ' +
      'by construction.',
    references: ['plan D19', 'PFR-013', 'NFR-009'],
  },

  {
    key: 'api-public-rules-route-public',
    stack: 'Api',
    path: '**/GetV1PublicRules',
    rules: ['AwsSolutions-APIG4', 'AwsSolutions-COG4'],
    reason:
      'GET /v1/public/rules is public by spec (US-055: the rules page is readable signed out); it returns published ' +
      'rule content only (no user data, no draft, no editor names), is throttled 5/10 per second and cacheable.',
    references: ['plan D19', 'FR-205', 'NFR-011'],
  },

  {
    key: 'api-auth-sign-up-route-public',
    stack: 'Api',
    path: '**/PostV1AuthSignUp',
    rules: ['AwsSolutions-APIG4', 'AwsSolutions-COG4'],
    reason:
      'POST /v1/auth/sign-up is public by spec (the caller has no token yet); throttled 2/5 per ' +
      'second and rate-limited per IP/email in the handler.',
    references: ['plan D19', 'FR-001', 'NFR-011'],
  },
  {
    key: 'api-auth-resend-code-route-public',
    stack: 'Api',
    path: '**/PostV1AuthResendCode',
    rules: ['AwsSolutions-APIG4', 'AwsSolutions-COG4'],
    reason:
      'POST /v1/auth/resend-code is public by spec (the caller has no token yet); throttled 2/5 ' +
      'per second and rate-limited in the handler.',
    references: ['plan D19', 'FR-001', 'NFR-011'],
  },
  {
    key: 'api-email-unsubscribe-route-public',
    stack: 'Api',
    path: '**/PostV1EmailUnsubscribe',
    rules: ['AwsSolutions-APIG4', 'AwsSolutions-COG4'],
    reason:
      'POST /v1/email/unsubscribe is public by spec (one-click unsubscribe from an email client, no ' +
      'JWT); the HMAC token is the credential, the response never reveals whether it matched, the ' +
      'route is throttled 1/5 per second and rate-limited per IP in the handler; GET is not routed.',
    references: ['plan D19', 'FR-103', 'NFR-011'],
  },

  // --- Workflows: account export / purge / jobs (002 T041) -----------------------------------
  {
    key: 'workflows-export-failed-queue-no-dlq',
    stack: 'Workflows',
    path: 'Account/ExportFailedQueue/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'export-failed IS the on-failure destination (dead-letter role) of the export-worker async ' +
      'invoke; it has no consumer by design (no polling cost), a DLQ of it adds nothing.',
    references: ['plan D19', 'ADR-0003', 'NFR-031', 'FR-021'],
  },
  {
    key: 'workflows-purge-state-machine-logging-error',
    stack: 'Workflows',
    path: 'Account/PurgeStateMachine/Resource',
    cfnType: 'AWS::StepFunctions::StateMachine',
    rules: ['AwsSolutions-SF1'],
    reason:
      'Logging level is ERROR with includeExecutionData=false on purpose: the execution input holds ' +
      'the account sub, and ALL would write personal data to CloudWatch Logs (data minimisation).',
    references: ['plan D19', 'FR-024', 'NFR-014', 'NFR-020'],
  },
  {
    key: 'workflows-purge-state-machine-role-wildcards',
    stack: 'Workflows',
    path: 'Account/PurgeStateMachine/Role/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: [
      'AwsSolutions-IAM5[Resource::<AccountPurgeWorkerFunctionE00CC974.Arn>:*]',
      'AwsSolutions-IAM5[Resource::*]',
    ],
    reason:
      'lambda:InvokeFunction on the purge-worker ARN and its versions/aliases (<arn>:*, generated by ' +
      'LambdaInvoke); Resource * only for X-Ray PutTraceSegments/PutTelemetryRecords and the log ' +
      'delivery actions, which accept no resource (tracing NFR-029).',
    references: ['plan D19', 'FR-024', 'NFR-013', 'NFR-029'],
  },
  // --- Workflows: pets (003 T030) ------------------------------------------------------------
  {
    key: 'workflows-pets-failed-queue-no-dlq',
    stack: 'Workflows',
    path: 'Pets/PetsFailedQueue/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'pets-failed IS the dead-letter queue (EventBridge target DLQ, doc-processor on-failure ' +
      'destination, pet-purge failure notice); it has no consumer by design (no polling cost), a DLQ ' +
      'of it adds nothing.',
    references: ['plan D19', 'ADR-0003', 'NFR-031', 'FR-055'],
  },
  {
    key: 'workflows-pet-purge-state-machine-logging-error',
    stack: 'Workflows',
    path: 'Pets/PurgeStateMachine/Resource',
    cfnType: 'AWS::StepFunctions::StateMachine',
    rules: ['AwsSolutions-SF1'],
    reason:
      'Logging level is ERROR with includeExecutionData=false on purpose: the execution input holds ' +
      'the owner sub and the pet id, and ALL would write them to CloudWatch Logs (data minimisation).',
    references: ['plan D19', 'FR-055', 'NFR-014', 'NFR-020'],
  },
  {
    key: 'workflows-pet-purge-state-machine-role-wildcards',
    stack: 'Workflows',
    path: 'Pets/PurgeStateMachine/Role/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: [
      'AwsSolutions-IAM5[Resource::<PetsPurgeWorkerFunction38D9AC59.Arn>:*]',
      'AwsSolutions-IAM5[Resource::*]',
    ],
    reason:
      'lambda:InvokeFunction on the pet-purge-worker ARN and its versions/aliases (<arn>:*, generated ' +
      'by LambdaInvoke); Resource * only for X-Ray PutTraceSegments/PutTelemetryRecords and the log ' +
      'delivery actions, which accept no resource (tracing NFR-029). sqs:SendMessage is on the ' +
      'pets-failed ARN only.',
    references: ['plan D19', 'FR-055', 'NFR-013', 'NFR-029'],
  },

  {
    key: 'workflows-scheduler-target-role-invoke',
    stack: 'Workflows',
    path: 'SchedulerRoleForTarget-*/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: ['AwsSolutions-IAM5[Resource::<AccountJobsFunction2BD24B4F.Arn>:*]'],
    reason:
      'The Scheduler target role of account-jobs gets lambda:InvokeFunction on the function ARN and ' +
      'its versions/aliases (<arn>:*), generated by the Scheduler Lambda target; nothing else.',
    references: ['plan D19', 'FR-215', 'NFR-013'],
  },

  // --- Workflows: imports (007 T027) -------------------------------------------------------
  {
    key: 'workflows-imports-failed-queue-no-dlq',
    stack: 'Workflows',
    path: 'Imports/ImportsFailedQueue/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'imports-failed IS the dead-letter queue (scan-completed-imports rule target DLQ and on-failure ' +
      'destination of import-worker); it has no consumer by design (no polling cost), a DLQ of it adds nothing.',
    references: ['plan D19', 'ADR-0019', 'NFR-031', 'FR-133'],
  },

  // --- Workflows: reminders (004 T029) -------------------------------------------------------
  {
    key: 'workflows-notifications-failed-queue-no-dlq',
    stack: 'Workflows',
    path: 'Reminders/NotificationsFailedQueue/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'notifications-failed IS the dead-letter queue (ses-events rule target DLQ and on-failure ' +
      'destination); it has no consumer by design (no polling cost), a DLQ of it adds nothing.',
    references: ['plan D19', 'ADR-0003', 'NFR-031', 'FR-105'],
  },
  {
    key: 'workflows-sweep-schedule-role-invoke',
    stack: 'Workflows',
    path: 'Reminders/SweepScheduleRole/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: ['AwsSolutions-IAM5[Resource::<RemindersSweepFunction3904DFDE.Arn>:*]'],
    reason:
      'The schedule role gets lambda:InvokeFunction on the notification-sweep ARN and its ' +
      'versions/aliases (<arn>:*), generated by the Scheduler Lambda target; nothing else.',
    references: ['plan D19', 'FR-101', 'NFR-013'],
  },

  {
    key: 'api-rules-schedule-role-invoke',
    stack: 'Api',
    path: 'Rules/ScheduleRole/DefaultPolicy/Resource',
    cfnType: 'AWS::IAM::Policy',
    rules: ['AwsSolutions-IAM5[Resource::<RulesJobFunction8453C7AE.Arn>:*]'],
    reason:
      'The schedule role gets lambda:InvokeFunction on the rules-staleness-job ARN and its versions/aliases ' +
      '(<arn>:*), generated by the Scheduler Lambda target; nothing else.',
    references: ['plan D19', 'FR-205', 'NFR-013'],
  },

  {
    key: 'api-trip-reevaluation-failed-queue-no-dlq',
    stack: 'Api',
    path: 'Travel/TripReevaluationFailedQueue/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'trip-reevaluation-failed IS the dead-letter queue (stream mapping on-failure destination and async on-failure ' +
      'destination of trip-reevaluator); it has no consumer by design (no polling cost, CD-3), a DLQ of it adds nothing.',
    references: ['plan D19', 'NFR-031', 'FR-164'],
  },
  {
    key: 'api-metrics-aggregation-failed-queue-no-dlq',
    stack: 'Api',
    path: 'Metrics/MetricsAggregationFailedQueue/Resource',
    cfnType: 'AWS::SQS::Queue',
    rules: ['AwsSolutions-SQS3'],
    reason:
      'metrics-aggregation-failed IS the dead-letter queue (stream mapping on-failure destination of ' +
      'metrics-aggregator); it has no consumer by design (no polling cost, CD-1, CD-6 OFF), a DLQ of it adds nothing.',
    references: ['plan D19', 'NFR-031', 'FR-206'],
  },

  // --- Web (T054) ----------------------------------------------------------------------------
  {
    key: 'web-distribution-no-geo-restriction',
    stack: 'Web',
    path: '**',
    cfnType: 'AWS::CloudFront::Distribution',
    rules: ['AwsSolutions-CFR1'],
    reason: 'The PWA serves users in every country; no geo restriction is required.',
    references: ['plan D19', 'PFR-017'],
  },
  {
    key: 'web-distribution-no-waf',
    stack: 'Web',
    path: '**',
    cfnType: 'AWS::CloudFront::Distribution',
    rules: ['AwsSolutions-CFR2'],
    reason:
      'No AWS WAF (fixed monthly cost); rate limiting uses API Gateway throttling per ADR-0012.',
    references: ['plan D19', 'ADR-0012', 'NFR-031'],
  },
  {
    key: 'web-distribution-no-access-logs',
    stack: 'Web',
    path: '**',
    cfnType: 'AWS::CloudFront::Distribution',
    rules: ['AwsSolutions-CFR3'],
    reason: 'No CloudFront access-log bucket in the MVP (cost); static assets only.',
    references: ['plan D19', 'NFR-031'],
  },
  {
    key: 'web-distribution-default-certificate',
    stack: 'Web',
    path: '**',
    cfnType: 'AWS::CloudFront::Distribution',
    rules: ['AwsSolutions-CFR4'],
    reason:
      'Fallback mode has no domain, so CloudFront uses its default certificate (TLSv1 policy ' +
      'cannot be raised); domain mode uses the ACM certificate with TLSv1.2_2021 (ADR-0014).',
    references: ['plan D19', 'ADR-0014', 'PFR-005'],
    when: { domainMode: false },
  },
  {
    key: 'web-bucket-no-access-logs',
    stack: 'Web',
    path: '**',
    cfnType: 'AWS::S3::Bucket',
    rules: ['AwsSolutions-S1'],
    reason:
      'No S3 server access-log bucket in the MVP (cost); the web bucket is private and only read ' +
      'by CloudFront through OAC.',
    references: ['plan D19', 'PFR-017', 'NFR-031'],
  },

  // --- Lambda-hosting stacks (T013 AppFunction) ----------------------------------------------
  ...LAMBDA_STACKS.flatMap(lambdaEntries),
];

const REFERENCE = /^(ADR-\d{4}|NFR-\d{3}|PFR-\d{3}|FR-\d{3}|CF-\d+)$/;
const ALLOWED_REFERENCE = /^(ADR-\d{4}|NFR-\d{3}|PFR-\d{3}|FR-\d{3}|CF-\d+|plan D\d+)$/;
const RULE_ID = /^AwsSolutions-[A-Z0-9]+(\[.+\])?$/;
const IAM5_TYPES = new Set(['AWS::IAM::Policy', 'AWS::IAM::Role']);
export const MIN_REASON_LENGTH = 20;

function hasLiteralSegment(path: string): boolean {
  return path.split('/').some((segment) => /[^*]/.test(segment));
}

/** Problems of one entry (empty when valid). */
export function nagEntryProblems(entry: NagSuppressionEntry): string[] {
  const problems: string[] = [];
  if (entry.reason.trim().length < MIN_REASON_LENGTH) {
    problems.push(`reason shorter than ${MIN_REASON_LENGTH} characters`);
  }
  if (!entry.references.some((ref) => REFERENCE.test(ref))) {
    problems.push('no ADR/NFR/PFR/FR/CF reference');
  }
  for (const ref of entry.references) {
    if (!ALLOWED_REFERENCE.test(ref)) problems.push(`malformed reference "${ref}"`);
  }
  if (entry.rules.length === 0) problems.push('no rule');
  for (const rule of entry.rules) {
    if (!RULE_ID.test(rule)) problems.push(`malformed rule id "${rule}"`);
  }
  if (entry.path.trim() === '' || entry.path.startsWith('/') || entry.path.endsWith('/')) {
    problems.push('path must be a non-empty relative construct path');
  }
  if (!hasLiteralSegment(entry.path) && entry.cfnType === undefined) {
    problems.push('stack-wide path: add a literal segment or a cfnType');
  }
  if (entry.rules.some((rule) => rule.startsWith('AwsSolutions-IAM5'))) {
    if (!hasLiteralSegment(entry.path) || !IAM5_TYPES.has(entry.cfnType ?? '')) {
      problems.push(
        'IAM5 needs a literal path segment and cfnType AWS::IAM::Policy or AWS::IAM::Role',
      );
    }
  }
  return problems;
}

/** Throws a NagRegistryError listing every invalid entry and duplicate key. */
export function validateNagRegistry(entries: readonly NagSuppressionEntry[]): void {
  const errors: string[] = [];
  const keys = new Set<string>();
  for (const entry of entries) {
    if (keys.has(entry.key)) errors.push(`${entry.key}: duplicate key`);
    keys.add(entry.key);
    for (const problem of nagEntryProblems(entry)) errors.push(`${entry.key}: ${problem}`);
  }
  if (errors.length > 0) {
    throw new NagRegistryError(`Invalid cdk-nag suppression registry:\n- ${errors.join('\n- ')}`);
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

/** Compiles a relative construct-path glob (see the header) to an anchored RegExp. */
export function compilePathGlob(glob: string): RegExp {
  const parts = glob.split('/');
  let source = '';
  parts.forEach((segment, index) => {
    const last = index === parts.length - 1;
    if (segment === '**') {
      source += last ? '.*' : '(?:[^/]+/)*';
    } else {
      source += segment.split('*').map(escapeRegExp).join('[^/]*') + (last ? '' : '/');
    }
  });
  return new RegExp(`^${source}$`);
}

/** Constructs of `stack` matching the entry (the stack itself never matches). */
export function findNagTargets(stack: Stack, entry: NagSuppressionEntry): IConstruct[] {
  const matcher = compilePathGlob(entry.path);
  const base = `${stack.node.path}/`;
  return stack.node.findAll().filter((construct) => {
    if (construct === stack || Stack.of(construct) !== stack) return false;
    const relative = construct.node.path.slice(base.length);
    if (!matcher.test(relative)) return false;
    if (entry.cfnType === undefined) return true;
    return CfnResource.isCfnResource(construct) && construct.cfnResourceType === entry.cfnType;
  });
}

function appliesTo(entry: NagSuppressionEntry, config: ResolvedConfig): boolean {
  const { envs, domainMode } = entry.when ?? {};
  if (envs !== undefined && !envs.includes(config.envName)) return false;
  if (domainMode !== undefined && domainMode !== config.domainMode) return false;
  return true;
}

interface StackReport {
  applied: AppliedSuppression[];
  missing: NagSuppressionEntry[];
  skipped: NagSuppressionEntry[];
}

/**
 * Acknowledges the registry entries of `stackId` on `stack`. Every stack function below is this
 * call with its own id; `entries` defaults to the registry (tests pass their own).
 */
export function applyStackSuppressions(
  stackId: StackId,
  stack: Stack | undefined,
  config: ResolvedConfig,
  entries: readonly NagSuppressionEntry[] = NAG_SUPPRESSIONS,
): NagSuppressionReport {
  const own = entries.filter((entry) => entry.stack === stackId);
  validateNagRegistry(own);
  const report: StackReport = { applied: [], missing: [], skipped: [] };
  for (const entry of own) {
    if (stack === undefined || !appliesTo(entry, config)) {
      report.skipped.push(entry);
      continue;
    }
    const targets = findNagTargets(stack, entry);
    if (targets.length === 0) {
      report.missing.push(entry);
      continue;
    }
    const reason = `${entry.reason} [${entry.references.join(', ')}]`;
    for (const target of targets) {
      Validations.of(target).acknowledge(...entry.rules.map((id) => ({ id, reason })));
    }
    report.applied.push({ entry, paths: targets.map((target) => target.node.path) });
  }
  return report;
}

export const applyEdgeCertSuppressions = (
  s: Stack | undefined,
  c: ResolvedConfig,
): NagSuppressionReport => applyStackSuppressions('EdgeCert', s, c);
export const applyFoundationSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Foundation', s, c);
export const applyWebSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Web', s, c);
export const applyDataSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Data', s, c);
export const applyMessagingSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Messaging', s, c);
export const applyAuthSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Auth', s, c);
export const applyWorkflowsSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Workflows', s, c);
export const applyApiSuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Api', s, c);
export const applyObservabilitySuppressions = (s: Stack, c: ResolvedConfig): NagSuppressionReport =>
  applyStackSuppressions('Observability', s, c);

const REPORTS = new WeakMap<IConstruct, NagSuppressionReport>();

function merge(reports: readonly NagSuppressionReport[]): NagSuppressionReport {
  return {
    applied: reports.flatMap((r) => r.applied),
    missing: reports.flatMap((r) => r.missing),
    skipped: reports.flatMap((r) => r.skipped),
  };
}

/**
 * Applies every stack function now and keeps the report for `nagSuppressionReport(app)`.
 * Prefer `registerNagSuppressions` (lazy); this eager form only covers constructs that exist.
 */
export function applyNagSuppressions(
  stacks: AppStacks,
  config: ResolvedConfig,
): NagSuppressionReport {
  const report = merge([
    applyEdgeCertSuppressions(stacks.edgeCert, config),
    applyFoundationSuppressions(stacks.foundation, config),
    applyWebSuppressions(stacks.web, config),
    applyDataSuppressions(stacks.data, config),
    applyMessagingSuppressions(stacks.messaging, config),
    applyAuthSuppressions(stacks.auth, config),
    applyWorkflowsSuppressions(stacks.workflows, config),
    applyApiSuppressions(stacks.api, config),
    applyObservabilitySuppressions(stacks.observability, config),
  ]);
  REPORTS.set(stacks.foundation.node.root, report);
  return report;
}

/**
 * Applies the registry lazily, at synthesis, so it covers the FINAL construct tree (including
 * constructs added after `buildApp`, such as test probes). CDK invokes aspects top-down before
 * `prepare` and before the validation plugins (cdk-nag) run; the aspect acts once, when it visits
 * the app root, which is visited before any of its descendants. Constructs created by other
 * aspects later in the same pass are not covered (none exist in this app).
 */
export class NagSuppressionsAspect implements IAspect {
  private done = false;

  public constructor(
    private readonly stacks: AppStacks,
    private readonly config: ResolvedConfig,
  ) {}

  public visit(node: IConstruct): void {
    if (this.done || node !== node.node.root) return;
    this.done = true;
    applyNagSuppressions(this.stacks, this.config);
  }
}

/** Registers `NagSuppressionsAspect` on the app (called once by `buildApp`). */
export function registerNagSuppressions(stacks: AppStacks, config: ResolvedConfig): void {
  Aspects.of(stacks.foundation.node.root).add(new NagSuppressionsAspect(stacks, config));
}

/** Report of the registry on this app; defined once the app has been synthesised. */
export function nagSuppressionReport(app: App | IConstruct): NagSuppressionReport | undefined {
  return REPORTS.get(app.node.root);
}
