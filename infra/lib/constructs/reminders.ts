// Reminders construct of the Workflows stack (004 T029, plan "AWS Architecture Impact", D2, D13, D17, D21):
// [FR-101] [FR-105] [FR-107] [NFR-006] [NFR-013] [NFR-029]
//
// - `notification-sweep` (512 MB / 290 s, `Tracing.PASS_THROUGH` per CD-4, async retry 0): in-process sender
//   paced by `SES_SEND_RATE`; invoked by the EventBridge Scheduler schedule `rate(5 minutes)` (retry 0, own
//   role `truffe-pet-health-<env>-notification-sweep-schedule-role`, the maintainer operator policy names it).
// - `ses-events` (256 MB / 30 s): target of the env-scoped rule on the SES configuration-set tag (bounce and
//   complaint events of the default bus), async retries 2, max event age 6 h, DLQ `notifications-failed`.
// - `notifications-failed`: SQS (SSE-SQS, 14 days), NO consumer (no polling cost).
// Permissions only through explicit statements on literal ARNs; the env boundary caps them. No SES enablement.
import { Duration, Stack } from 'aws-cdk-lib';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { Effect, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import type { UserPool } from 'aws-cdk-lib/aws-cognito';
import { Tracing } from 'aws-cdk-lib/aws-lambda';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import {
  Schedule,
  ScheduleExpression,
  ScheduleGroup,
  ScheduleTargetInput,
} from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke as ScheduleLambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { JOBS_SCHEDULE_GROUP_NAME } from '../stacks/foundation-stack.ts';
import { resourceName, ssmPath } from '../naming.ts';
import { AppFunction } from './app-function.ts';
import { EnvScopedRule } from './env-scoped-rule.ts';

/** Short names (`truffe-pet-health-<env>-<name>`). */
export const REMINDERS_NAMES = {
  sweep: 'notification-sweep',
  sesEvents: 'ses-events',
  failedQueue: 'notifications-failed',
  schedule: 'notification-sweep',
  scheduleRole: 'notification-sweep-schedule-role',
  sesEventsRule: 'ses-events',
} as const;

/** SES -> EventBridge detail-types (aws.ses, `Email Bounced` / `Email Complaint Received`). */
export const SES_EVENT_DETAIL_TYPES = ['Email Bounced', 'Email Complaint Received'] as const;
/** The sweep runs every 5 minutes. */
export const SWEEP_RATE_MINUTES = 5;
export const SWEEP_TIMEOUT_SECONDS = 290;

export interface RemindersProps {
  readonly config: ResolvedConfig;
  readonly mainTable: Table;
  readonly userPool: UserPool;
  /** SES identity ARN (undefined: no identity in this mode, no `ses:SendEmail` grant). */
  readonly sesIdentityArn: string | undefined;
  readonly configurationSetName: string;
  /** `https://<webHost>` or the CloudFront origin (links in emails). */
  readonly webBaseUrl: string;
  /** `https://<apiHost>` in domain mode; undefined in fallback mode (the execute-api URL would cycle). */
  readonly apiBaseUrl: string | undefined;
}

export class Reminders extends Construct {
  public readonly sweep: AppFunction;
  public readonly sesEvents: AppFunction;
  public readonly failedQueue: Queue;
  public readonly schedule: Schedule;
  public readonly scheduleRole: Role;
  public readonly sesEventsRule: EnvScopedRule;

  public constructor(scope: Construct, id: string, props: RemindersProps) {
    super(scope, id);
    const { config, mainTable, userPool } = props;
    const stack = Stack.of(this);
    const ssmArn = (name: string): string =>
      stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) });
    const allow = (fn: AppFunction, actions: string[], resources: string[]): void =>
      fn.fn.addToRolePolicy(new PolicyStatement({ effect: Effect.ALLOW, actions, resources }));

    const fromEmailParam = ssmPath(config, 'messaging', 'from-email');
    const configSetParam = ssmPath(config, 'messaging', 'configuration-set-name');
    // The unsubscribe token is an HKDF subkey of this same key (plan D8): no other parameter.
    const hmacKeyArn = ssmArn(ssmPath(config, 'api', 'email-hmac-key'));
    const allowList = (config.emailAllowList ?? []).join(',');
    const indexArns = [1, 2].map((n) => `${mainTable.tableArn}/index/GSI${n}`);

    // --- notifications-failed (no consumer) ------------------------------------------------------
    this.failedQueue = new Queue(this, 'NotificationsFailedQueue', {
      queueName: resourceName(config, REMINDERS_NAMES.failedQueue),
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // --- notification-sweep -----------------------------------------------------------------------
    this.sweep = new AppFunction(this, 'Sweep', {
      config,
      name: REMINDERS_NAMES.sweep,
      metricsContext: 'Notifications',
      entry: 'services/api/src/notifications/sweep-handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(SWEEP_TIMEOUT_SECONDS),
      tracing: Tracing.PASS_THROUGH,
      description: 'Reminder sweep and in-process email sender, every 5 minutes (FR-101, FR-107).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        USER_POOL_ID: userPool.userPoolId,
        WEB_BASE_URL: props.webBaseUrl,
        ...(props.apiBaseUrl !== undefined && { API_BASE_URL: props.apiBaseUrl }),
        SES_SEND_RATE: String(config.notifications.sesSendRatePerSecond),
        SWEEP_GROUPS_PER_SECOND: String(config.notifications.sweepGroupsPerSecond),
        MESSAGING_FROM_EMAIL_PARAM: fromEmailParam,
        MESSAGING_CONFIGURATION_SET_PARAM: configSetParam,
        ...(allowList !== '' && { EMAIL_ALLOW_LIST: allowList }),
        // Dev only (the schema refuses `true` for prod): absent otherwise, never "false" (D21).
        ...(config.allowClockOverride && { ALLOW_CLOCK_OVERRIDE: 'true' }),
      },
    });
    const sweepFn = this.sweep;
    // A missed run is caught up by the next one: no retry, no destination.
    sweepFn.fn.configureAsyncInvoke({ retryAttempts: 0 });
    allow(
      sweepFn,
      [
        'dynamodb:GetItem',
        'dynamodb:BatchGetItem',
        'dynamodb:Query',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'dynamodb:DeleteItem',
        'dynamodb:BatchWriteItem',
        // TransactWriteItems has no IAM action of its own: it is authorised through the per-item actions
        // (Put/Update/Delete), and a ConditionCheck entry needs ConditionCheckItem (005 dose chain, S-1).
        'dynamodb:ConditionCheckItem',
      ],
      [mainTable.tableArn, ...indexArns],
    );
    allow(sweepFn, ['cognito-idp:AdminGetUser'], [userPool.userPoolArn]);
    allow(
      sweepFn,
      ['ssm:GetParameter', 'ssm:GetParameters'],
      [ssmArn(fromEmailParam), ssmArn(configSetParam), hmacKeyArn],
    );
    if (props.sesIdentityArn !== undefined) {
      allow(
        sweepFn,
        ['ses:SendEmail'],
        [
          props.sesIdentityArn,
          stack.formatArn({
            service: 'ses',
            resource: 'configuration-set',
            resourceName: props.configurationSetName,
          }),
        ],
      );
    }

    // --- schedule (own role, retry 0) -----------------------------------------------------------
    this.scheduleRole = new Role(this, 'SweepScheduleRole', {
      roleName: resourceName(config, REMINDERS_NAMES.scheduleRole),
      assumedBy: new ServicePrincipal('scheduler.amazonaws.com', {
        // Confused-deputy guard (S-1): the SCHEDULE GROUP ARN, not a schedule ARN (AWS Scheduler docs).
        conditions: {
          StringEquals: {
            'aws:SourceAccount': config.account,
            'aws:SourceArn': stack.formatArn({
              service: 'scheduler',
              resource: 'schedule-group',
              resourceName: resourceName(config, JOBS_SCHEDULE_GROUP_NAME),
            }),
          },
        },
      }),
      description: 'EventBridge Scheduler role: invokes notification-sweep only.',
    });
    this.schedule = new Schedule(this, 'SweepSchedule', {
      scheduleName: resourceName(config, REMINDERS_NAMES.schedule),
      description: `Reminder sweep every ${SWEEP_RATE_MINUTES} minutes (FR-101).`,
      scheduleGroup: ScheduleGroup.fromScheduleGroupName(
        this,
        'SweepScheduleGroup',
        resourceName(config, JOBS_SCHEDULE_GROUP_NAME),
      ),
      schedule: ScheduleExpression.rate(Duration.minutes(SWEEP_RATE_MINUTES)),
      target: new ScheduleLambdaInvoke(sweepFn.fn, {
        role: this.scheduleRole,
        retryAttempts: 0,
        input: ScheduleTargetInput.fromObject({ mode: 'run' }),
      }),
    });

    // --- ses-events ----------------------------------------------------------------------------------
    this.sesEvents = new AppFunction(this, 'SesEvents', {
      config,
      name: REMINDERS_NAMES.sesEvents,
      metricsContext: 'Notifications',
      entry: 'services/api/src/notifications/ses-events.ts',
      memorySize: 256,
      timeout: Duration.seconds(30),
      description: 'Suppresses the address of a permanent bounce or a complaint (FR-105).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        SES_CONFIGURATION_SET: props.configurationSetName,
      },
    });
    const eventsFn = this.sesEvents;
    allow(eventsFn, ['dynamodb:Query'], [`${mainTable.tableArn}/index/GSI2`]);
    // S-4: only the USER# partition (suppression flags), with a Null guard (same pattern as api-admin).
    eventsFn.fn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['dynamodb:UpdateItem'],
        resources: [mainTable.tableArn],
        conditions: {
          'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['USER#*'] },
          Null: { 'dynamodb:LeadingKeys': 'false' },
        },
      }),
    );
    allow(eventsFn, ['ssm:GetParameter'], [hmacKeyArn]);
    eventsFn.fn.configureAsyncInvoke({
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(this.failedQueue),
    });

    this.sesEventsRule = new EnvScopedRule(this, 'SesEventsRule', {
      config,
      name: REMINDERS_NAMES.sesEventsRule,
      description: `Sends ${config.envName} SES bounce and complaint events to ses-events (FR-105).`,
      eventPattern: {
        source: ['aws.ses'],
        detailType: [...SES_EVENT_DETAIL_TYPES],
        detail: { mail: { tags: { 'ses:configuration-set': [props.configurationSetName] } } },
      },
      envField: {
        path: ['detail', 'mail', 'tags', 'ses:configuration-set'],
        value: props.configurationSetName,
      },
      targets: [
        new LambdaFunction(eventsFn.fn, {
          retryAttempts: 2,
          maxEventAge: Duration.hours(6),
          deadLetterQueue: this.failedQueue,
        }),
      ],
    });
  }
}
