// Workflows stack: EventBridge rules, schedules, state machines of later slices. Depends on Data (plan D7).
// 000 ships one rule (T039): `truffe-pet-health-<env>-scan-completed-log`, which copies the env's
// `ScanCompleted` events of the documents bucket to `/truffe-pet-health/<env>/events/scan-completed`
// (30 days). [PLT-05] [PFR-012] [NFR-020]
import { ArnFormat, CfnOutput, Stack } from 'aws-cdk-lib';
import {
  EventField,
  RuleTargetInput,
  type IRule,
  type IRuleTarget,
  type RuleTargetConfig,
} from 'aws-cdk-lib/aws-events';
import { Effect, PolicyStatement, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { LogGroup, ResourcePolicy, RetentionDays } from 'aws-cdk-lib/aws-logs';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { Account } from '../constructs/account.ts';
import { BUCKET_NAMES } from '../constructs/buckets.ts';
import { EnvScopedRule } from '../constructs/env-scoped-rule.ts';
import { Imports } from '../constructs/imports.ts';
import { Pets } from '../constructs/pets.ts';
import { Reminders } from '../constructs/reminders.ts';
import { bucketName, logGroupName, resourceName } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { AuthStack } from './auth-stack.ts';
import type { DataStack } from './data-stack.ts';
import type { MessagingStack } from './messaging-stack.ts';

/** Short name of the ScanCompleted log rule (`truffe-pet-health-<env>-scan-completed-log`). */
export const SCAN_COMPLETED_LOG_RULE = 'scan-completed-log';

/** Segments of the ScanCompleted log group (`/truffe-pet-health/<env>/events/scan-completed`). */
export const SCAN_COMPLETED_LOG_GROUP_SEGMENTS = ['events', 'scan-completed'] as const;

/** Short name of the account-level CloudWatch Logs resource policy for EventBridge delivery. */
export const EVENTS_TO_LOGS_POLICY = 'events-to-logs';

const LOG_RETENTION: Record<ResolvedConfig['logRetentionDays'], RetentionDays> = {
  30: RetentionDays.ONE_MONTH,
};

/**
 * EventBridge -> CloudWatch Logs target WITHOUT the custom resource of
 * `aws-events-targets.CloudWatchLogGroup` (an `AwsCustomResource` Lambda calling
 * `logs:PutResourcePolicy` on `*`, with a non-pinned runtime and a latest-SDK install at deploy
 * time). The resource policy is a native `AWS::Logs::ResourcePolicy` created by the stack instead.
 * The target ARN has the same form as CDK's (`arn:...:log-group:<name>`, no `:*`).
 *
 * An input transformer logs only non-identifying fields: `detail.key` (it holds the owner's Cognito
 * `sub`, data-model �4) and `detail.versionId` are dropped (CR-05, plan D16).
 */
class LogGroupTarget implements IRuleTarget {
  public constructor(private readonly logGroup: LogGroup) {}

  public bind(_rule: IRule, _id?: string): RuleTargetConfig {
    return {
      arn: Stack.of(this.logGroup).formatArn({
        service: 'logs',
        resource: 'log-group',
        arnFormat: ArnFormat.COLON_RESOURCE_NAME,
        resourceName: this.logGroup.logGroupName,
      }),
      targetResource: this.logGroup,
      // A CloudWatch Logs target accepts exactly `{"timestamp", "message"}` (message is a string).
      input: RuleTargetInput.fromObject({
        timestamp: EventField.time,
        message: [
          `id=${EventField.eventId}`,
          `env=${EventField.fromPath('$.detail.env')}`,
          `bucket=${EventField.fromPath('$.detail.bucket')}`,
          `status=${EventField.fromPath('$.detail.status')}`,
          `signature=${EventField.fromPath('$.detail.signature')}`,
          `engine=${EventField.fromPath('$.detail.engine')}`,
          `dbVersion=${EventField.fromPath('$.detail.dbVersion')}`,
          `scannedAt=${EventField.fromPath('$.detail.scannedAt')}`,
        ].join(' '),
      }),
    };
  }
}

export interface WorkflowsStackProps extends AppStackProps {
  readonly data: DataStack;
  /** User pool (Cognito grants of the account functions, 002). */
  readonly auth: AuthStack;
  /** SES identity and configuration set (emails of the account functions, 002). */
  readonly messaging: MessagingStack;
}

/** `TruffePetHealth-<Env>-Workflows`. */
export class WorkflowsStack extends AppStack {
  public readonly data: DataStack;
  /** `truffe-pet-health-<env>-scan-completed-log` (PFR-012). */
  public readonly scanCompletedLogRule: EnvScopedRule;
  /** `/truffe-pet-health/<env>/events/scan-completed`, 30 days (NFR-020). */
  public readonly scanCompletedLogGroup: LogGroup;
  /** Lets `events.amazonaws.com` write to the log group, only for the rule above. */
  public readonly eventsToLogsPolicy: ResourcePolicy;
  /** Export / purge workers, account-purge state machine, daily jobs (002 T041). */
  public readonly accountFlows: Account;
  /** doc-processor, pet-purge, pets-failed (003 T030). */
  public readonly petFlows: Pets;
  /** notification-sweep, ses-events, notifications-failed (004 T029). */
  public readonly reminderFlows: Reminders;
  /** import-worker, imports-failed, scan-completed-imports, dev extractor-mode parameter (007 T027). */
  public readonly importFlows: Imports;

  public constructor(scope: Construct, id: string, props: WorkflowsStackProps) {
    super(scope, id, props);
    this.data = props.data;
    const { config } = props;

    const scanCompletedLogGroupName = logGroupName(config, ...SCAN_COMPLETED_LOG_GROUP_SEGMENTS);
    this.scanCompletedLogGroup = new LogGroup(this, 'ScanCompletedLogGroup', {
      logGroupName: scanCompletedLogGroupName,
      retention: LOG_RETENTION[config.logRetentionDays],
      removalPolicy: config.removalPolicy,
    });

    // Literal rule ARN (the rule has an explicit name): the policy then does not reference the
    // rule, so the rule can depend on the policy (the target only receives events once
    // events.amazonaws.com may write) without a dependency cycle.
    const ruleName = resourceName(config, SCAN_COMPLETED_LOG_RULE);
    const ruleArn = this.formatArn({
      service: 'events',
      resource: 'rule',
      resourceName: ruleName,
    });

    // Account-level policy (CloudWatch Logs has no per-log-group resource policy in
    // CloudFormation), scoped to this log group, this account and this rule (aws:SourceArn).
    this.eventsToLogsPolicy = new ResourcePolicy(this, 'EventsToLogsPolicy', {
      resourcePolicyName: resourceName(config, EVENTS_TO_LOGS_POLICY),
      policyStatements: [
        new PolicyStatement({
          sid: 'ScanCompletedLogRuleDelivery',
          effect: Effect.ALLOW,
          principals: [new ServicePrincipal('events.amazonaws.com')],
          actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
          resources: [this.scanCompletedLogGroup.logGroupArn],
          conditions: {
            StringEquals: { 'aws:SourceAccount': this.account },
            ArnEquals: { 'aws:SourceArn': ruleArn },
          },
        }),
      ],
    });

    this.scanCompletedLogRule = new EnvScopedRule(this, 'ScanCompletedLogRule', {
      config,
      name: SCAN_COMPLETED_LOG_RULE,
      description:
        `Copies ${config.envName} ScanCompleted events of the documents bucket to ` +
        `${scanCompletedLogGroupName} (PFR-012).`,
      eventPattern: {
        source: [AV_EVENT_SOURCE],
        detailType: [SCAN_COMPLETED_DETAIL_TYPE],
        detail: {
          env: [config.envName],
          bucket: [bucketName(config, BUCKET_NAMES.documents)],
        },
      },
      targets: [new LogGroupTarget(this.scanCompletedLogGroup)],
    });
    this.scanCompletedLogRule.node.addDependency(this.eventsToLogsPolicy);

    // --- Account: export, purge, daily jobs (002 T041) ------------------------------------------
    const { tables, buckets, foundation, web } = props.data;
    this.accountFlows = new Account(this, 'Account', {
      config,
      mainTable: tables.main,
      auditTable: tables.audit,
      documents: buckets.documents,
      exports: buckets.exports,
      userContentKey: foundation.userContentKey,
      userPool: props.auth.userPool,
      sesIdentityArn: props.messaging.emailIdentity?.emailIdentityArn,
      configurationSetName: props.messaging.configurationSetName,
      appBaseUrl: web.webOrigin,
    });
    new CfnOutput(this, 'AccountPurgeStateMachineArn', {
      value: this.accountFlows.stateMachine.stateMachineArn,
      description: 'ARN of the account-purge state machine (api-account, account-jobs).',
    });
    this.petFlows = new Pets(this, 'Pets', {
      config,
      mainTable: tables.main,
      auditTable: tables.audit,
      documents: buckets.documents,
      userContentKey: foundation.userContentKey,
      accountJobs: this.accountFlows.jobs,
    });
    new CfnOutput(this, 'PetPurgeStateMachineArn', {
      value: this.petFlows.stateMachine.stateMachineArn,
      description: 'ARN of the pet-purge state machine (api-pets, account-jobs, runbook).',
    });
    new CfnOutput(this, 'DocProcessorFunctionName', {
      value: this.petFlows.docProcessor.functionName,
      description: 'Name of the doc-processor function (crop invoke from api-pets, runbook).',
    });
    new CfnOutput(this, 'PetsFailedQueueUrl', {
      value: this.petFlows.failedQueue.queueUrl,
      description: 'URL of the pets-failed queue (no consumer; triage by the operator).',
    });
    // --- Imports (007 T027): import-worker, imports-failed, scan-completed-imports rule ------------------
    this.importFlows = new Imports(this, 'Imports', {
      config,
      mainTable: tables.main,
      documents: buckets.documents,
      userContentKey: foundation.userContentKey,
      docProcessor: this.petFlows.docProcessor,
      userPool: props.auth.userPool,
      sesIdentityArn: props.messaging.emailIdentity?.emailIdentityArn,
      configurationSetName: props.messaging.configurationSetName,
      webBaseUrl: web.webOrigin,
    });
    new CfnOutput(this, 'ImportWorkerFunctionName', {
      value: this.importFlows.worker.functionName,
      description: 'Name of the import-worker function (runbook re-invoke, acceptance).',
    });
    new CfnOutput(this, 'ImportsFailedQueueUrl', {
      value: this.importFlows.failedQueue.queueUrl,
      description: 'URL of the imports-failed queue (no consumer; triage by the operator).',
    });
    if (this.importFlows.extractorMode !== undefined) {
      new CfnOutput(this, 'ExtractorModeParameterName', {
        value: this.importFlows.extractorMode.parameterName,
        description: 'Dev only: SSM parameter holding the import extractor mode (Bedrock window).',
      });
    }
    new CfnOutput(this, 'ExportWorkerFunctionName', {
      value: this.accountFlows.exportWorker.functionName,
      description: 'Name of the export-worker function (async invoke from api-account).',
    });

    // --- Reminders: sweep, schedule, ses-events (004 T029) ----------------------------------------
    this.reminderFlows = new Reminders(this, 'Reminders', {
      config,
      mainTable: tables.main,
      userPool: props.auth.userPool,
      sesIdentityArn: props.messaging.emailIdentity?.emailIdentityArn,
      configurationSetName: props.messaging.configurationSetName,
      webBaseUrl: web.webOrigin,
      // Fallback mode: the execute-api URL lives in the Api stack, which depends on this one.
      apiBaseUrl: config.domainMode && config.apiHost ? `https://${config.apiHost}` : undefined,
    });
    new CfnOutput(this, 'NotificationSweepFunctionName', {
      value: this.reminderFlows.sweep.functionName,
      description: 'Name of the notification-sweep function (smoke probe, runbook, acceptance).',
    });
    new CfnOutput(this, 'SesEventsFunctionName', {
      value: this.reminderFlows.sesEvents.functionName,
      description: 'Name of the ses-events function (smoke, acceptance).',
    });
    new CfnOutput(this, 'NotificationsFailedQueueUrl', {
      value: this.reminderFlows.failedQueue.queueUrl,
      description: 'URL of the notifications-failed queue (no consumer; triage by the operator).',
    });
    new CfnOutput(this, 'NotificationSweepScheduleName', {
      value: this.reminderFlows.schedule.scheduleName,
      description: 'Name of the notification-sweep schedule (pause, resume, smoke).',
    });
  }
}
