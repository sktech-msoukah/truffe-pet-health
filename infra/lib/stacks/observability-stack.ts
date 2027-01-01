// Observability stack: operator dashboard, API 5xx-rate alarm and cost budgets. Depends on
// Foundation (alarm topic), Data (AV queue) and Api (HTTP API) (plan D7).
// [PLT-07] [PFR-019] [NFR-029] [NFR-031]
//
// - Dashboard `truffe-pet-health-<env>-platform` with the widgets of PFR-019. The six AV alarms are
//   created by the malware-scan construct (PFR-009/PFR-010): they are only shown here, never
//   duplicated.
// - Alarm `truffe-pet-health-<env>-api-5xx-rate`: 5xx / requests > 1% over 5 minutes, evaluated
//   only when the period had at least 20 requests (no alarm on a quiet API).
// - Budgets: `<prefix>-monthly` (cost-allocation tag filter `Environment=<env>`) and, in prod only,
//   `<prefix>-account` (whole account). ACTUAL notifications at 50/80/100% to the alarm topic, plus
//   the alarm email when configured.
import { Duration } from 'aws-cdk-lib';
import { CfnBudget } from 'aws-cdk-lib/aws-budgets';
import {
  Alarm,
  AlarmStatusWidget,
  ComparisonOperator,
  Dashboard,
  GraphWidget,
  LogQueryVisualizationType,
  LogQueryWidget,
  MathExpression,
  Metric,
  PeriodOverride,
  TextWidget,
  TreatMissingData,
  type IMetric,
} from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import {
  AV_METRICS_SERVICE,
  AvMetric,
  SCAN_STATUS_DIMENSION,
  avNamespace,
} from '@truffe-pet-health/shared/events/av-metrics';
import { ScanStatus } from '@truffe-pet-health/shared/events/scan-completed';
import type { Construct } from 'constructs';
import { LaunchAlarms } from '../constructs/launch-alarms.ts';
import { resourceName } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { ApiStack } from './api-stack.ts';
import type { AuthStack } from './auth-stack.ts';
import { TRIGGER_NAMES } from '../constructs/identity-triggers.ts';
import type { DataStack } from './data-stack.ts';
import type { FoundationStack } from './foundation-stack.ts';
import type { WorkflowsStack } from './workflows-stack.ts';

export interface ObservabilityStackProps extends AppStackProps {
  readonly foundation: FoundationStack;
  readonly data: DataStack;
  readonly api: ApiStack;
  /** Identity trigger functions (001 T043). */
  readonly auth: AuthStack;
  /** Account export / purge / jobs functions and the account-purge state machine (002 T043). */
  readonly workflows: WorkflowsStack;
}

/** Metric emitted by the post-confirmation trigger (services/api/src/identity/triggers/post-confirmation.ts). */
const RESET_SIGN_OUT_FAILED_METRIC = 'ResetSignOutFailed';

/** Short names (`truffe-pet-health-<env>-<name>`). */
export const OBSERVABILITY_NAMES = {
  dashboard: 'platform',
  api5xxAlarm: 'api-5xx-rate',
  identityErrorsAlarm: 'identity-errors',
  resetSignOutFailedAlarm: 'reset-signout-failed',
  accountErrorsAlarm: 'account-errors',
  petsFailedAlarm: 'pets-failed',
  notificationSweepAlarm: 'notification-sweep',
  envBudget: 'monthly',
  accountBudget: 'account',
} as const;

/** 5xx alarm settings (PFR-019, NFR-029: error rate > 1% over 5 minutes). */
export const API_5XX_ALARM = {
  period: Duration.minutes(5),
  thresholdPercent: 1,
  minRequests: 20,
} as const;

/** Budget notification thresholds in percent (NFR-031), all ACTUAL spend. */
export const BUDGET_THRESHOLDS = [50, 80, 100] as const;

/** Cost-allocation tag filter value of the per-env budget (`user:<TagKey>$<TagValue>`). */
export function environmentTagFilter(envName: string): string {
  return `user:Environment$${envName}`;
}

/** `TruffePetHealth-<Env>-Observability`: dashboard, API 5xx alarm and budgets. */
export class ObservabilityStack extends AppStack {
  public readonly foundation: FoundationStack;
  public readonly data: DataStack;
  public readonly api: ApiStack;
  public readonly auth: AuthStack;
  public readonly dashboard: Dashboard;
  public readonly api5xxAlarm: Alarm;
  /** Sum of Lambda Errors of the 8 identity functions > 0 over 15 minutes (001, NFR-014). */
  public readonly identityErrorsAlarm: Alarm;
  /** Sum of `ResetSignOutFailed` (EMF, post-confirmation) >= 1 over 5 minutes (001, NFR-014). */
  public readonly resetSignOutFailedAlarm: Alarm;
  /** Account functions errors + purge executions failed/timed out + export-failed depth (002, NFR-029). */
  public readonly accountErrorsAlarm: Alarm;
  /** pets-failed queue holds a message (003, owner decision C-1 option A, NFR-029). */
  public readonly petsFailedAlarm: Alarm;
  /** notification-sweep Errors Sum >= 1 over 3 x 5 min, missing data breaching (004, CD-2 option A). */
  public readonly notificationSweepAlarm: Alarm;
  /** 011 launch alarms (T031, CD-6): every alarm is created only when its config flag is true. */
  public readonly launchAlarms: LaunchAlarms;
  public readonly envBudget: CfnBudget;
  /** Prod only. */
  public readonly accountBudget: CfnBudget | undefined;

  public constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);
    this.foundation = props.foundation;
    this.data = props.data;
    this.api = props.api;
    this.auth = props.auth;
    const account = props.workflows.accountFlows;
    const { config } = this;
    const topic = this.foundation.alarmTopic;
    const httpApi = this.api.httpApi;

    // --- API 5xx rate alarm ------------------------------------------------------------------
    const period = API_5XX_ALARM.period;
    const requests = httpApi.metricCount({ period, statistic: 'Sum' });
    const serverErrors = httpApi.metricServerError({ period, statistic: 'Sum' });
    const errorRate = new MathExpression({
      expression: `IF(FILL(requests, 0) >= ${API_5XX_ALARM.minRequests}, 100 * FILL(errors, 0) / requests, 0)`,
      label: '5xx rate (%)',
      period,
      usingMetrics: { requests, errors: serverErrors },
    });
    this.api5xxAlarm = new Alarm(this, 'Api5xxRateAlarm', {
      alarmName: resourceName(config, OBSERVABILITY_NAMES.api5xxAlarm),
      alarmDescription: `API 5xx responses above ${API_5XX_ALARM.thresholdPercent}% of requests over 5 minutes, with at least ${API_5XX_ALARM.minRequests} requests (PFR-019, NFR-029).`,
      metric: errorRate,
      threshold: API_5XX_ALARM.thresholdPercent,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    this.api5xxAlarm.addAlarmAction(new SnsAction(topic));

    // --- Identity errors alarm (001 T043, NFR-014, plan D12: free AWS/Lambda metrics) ---------
    const identityFns = [
      this.api.identityFunction,
      this.api.signupReplayFunction,
      ...TRIGGER_NAMES.map((n) => this.auth.triggers.functions[n]),
    ];
    const idPeriod = Duration.minutes(15);
    const idMetrics: Record<string, IMetric> = {};
    identityFns.forEach((f, i) => {
      idMetrics[`e${i}`] = f.fn.metricErrors({ period: idPeriod, statistic: 'Sum' });
    });
    const identityErrors = new MathExpression({
      expression: Object.keys(idMetrics)
        .map((k) => `FILL(${k}, 0)`)
        .join(' + '),
      label: 'identity errors',
      period: idPeriod,
      usingMetrics: idMetrics,
    });
    this.identityErrorsAlarm = new Alarm(this, 'IdentityErrorsAlarm', {
      alarmName: resourceName(config, OBSERVABILITY_NAMES.identityErrorsAlarm),
      alarmDescription:
        'Any error in the 8 identity functions (api-identity, signup replay and 6 Cognito triggers) over 15 minutes (NFR-014).',
      metric: identityErrors,
      threshold: 0,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    this.identityErrorsAlarm.addAlarmAction(new SnsAction(topic));

    // --- Reset sign-out failed alarm (001 T083): custom EMF metric of the post-confirmation trigger ---
    this.resetSignOutFailedAlarm = new Alarm(this, 'ResetSignOutFailedAlarm', {
      alarmName: resourceName(config, OBSERVABILITY_NAMES.resetSignOutFailedAlarm),
      alarmDescription:
        'Global sign-out failed after a password reset: old sessions may still be valid (NFR-014).',
      metric: new Metric({
        namespace: `Truffe/${config.envName}/Identity`,
        metricName: RESET_SIGN_OUT_FAILED_METRIC,
        dimensionsMap: { service: 'cognito-post-confirmation' },
        statistic: 'Sum',
        period: Duration.minutes(5),
      }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    this.resetSignOutFailedAlarm.addAlarmAction(new SnsAction(topic));

    // --- Account errors alarm (002 T043, NFR-029) ------------------------------------------------
    // Cost choice: CloudWatch bills an alarm on a metric-math expression per metric it uses
    // (about USD 0.10 per metric per month, standard resolution). The plan's expression used 8
    // metrics (5 functions + 2 executions + queue = about USD 0.80). Folded to 6 metrics (about
    // USD 0.60 per env): Errors of the 3 Workflows functions (export-worker, purge-worker,
    // account-jobs), ExecutionsFailed + ExecutionsTimedOut of account-purge, and the depth of
    // export-failed. api-account / api-admin errors surface as 5xx and stay covered by the existing
    // api-5xx-rate alarm, so they are not repeated here. One alarm keeps the plan's name.
    const acPeriod = Duration.minutes(15);
    const acMetrics: Record<string, IMetric> = {
      e0: account.exportWorker.fn.metricErrors({ period: acPeriod, statistic: 'Sum' }),
      e1: account.purgeWorker.fn.metricErrors({ period: acPeriod, statistic: 'Sum' }),
      e2: account.jobs.fn.metricErrors({ period: acPeriod, statistic: 'Sum' }),
      f0: account.stateMachine.metricFailed({ period: acPeriod, statistic: 'Sum' }),
      t0: account.stateMachine.metricTimedOut({ period: acPeriod, statistic: 'Sum' }),
      q0: account.exportFailedQueue.metricApproximateNumberOfMessagesVisible({
        period: acPeriod,
        statistic: 'Maximum',
      }),
    };
    this.accountErrorsAlarm = new Alarm(this, 'AccountErrorsAlarm', {
      alarmName: resourceName(config, OBSERVABILITY_NAMES.accountErrorsAlarm),
      alarmDescription:
        'Errors of export-worker, purge-worker or account-jobs, a failed or timed out account-purge execution, or a message in export-failed, over 15 minutes (NFR-029).',
      metric: new MathExpression({
        expression: Object.keys(acMetrics)
          .map((k) => `FILL(${k}, 0)`)
          .join(' + '),
        label: 'account errors',
        period: acPeriod,
        usingMetrics: acMetrics,
      }),
      threshold: 0,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    this.accountErrorsAlarm.addAlarmAction(new SnsAction(topic));

    // --- pets-failed alarm (003 T031, owner decision C-1 = option A, NFR-029/NFR-031) -----------
    // The queue has no consumer: any visible message is a failed photo event, a failed doc-processor
    // invoke or a failed pet-purge execution to triage with the runbook. One metric, about USD 0.10
    // per month per env. Missing data (an idle queue publishes nothing) is not a breach.
    const petsFailedQueue = props.workflows.petFlows.failedQueue;
    this.petsFailedAlarm = new Alarm(this, 'PetsFailedAlarm', {
      alarmName: resourceName(config, OBSERVABILITY_NAMES.petsFailedAlarm),
      alarmDescription:
        'A message sits in pets-failed (photo processing or pet purge failed) for 15 minutes (NFR-029).',
      metric: petsFailedQueue.metricApproximateNumberOfMessagesVisible({
        period: Duration.minutes(15),
        statistic: 'Maximum',
      }),
      threshold: 0,
      comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: TreatMissingData.NOT_BREACHING,
    });
    this.petsFailedAlarm.addAlarmAction(new SnsAction(topic));

    // --- notification-sweep alarm (004 T030, owner decision CD-2 = option A, NFR-029/NFR-031) -----
    // The schedule invokes the sweep every 5 minutes, so a healthy sweep always publishes `Errors`
    // (0). Missing data therefore means the schedule stopped or the function is not invoked: breaching.
    // One metric, about USD 0.10 per month per env. CD-3: no SES reputation alarm until SES enablement.
    const reminders = props.workflows.reminderFlows;
    this.notificationSweepAlarm = new Alarm(this, 'NotificationSweepAlarm', {
      alarmName: resourceName(config, OBSERVABILITY_NAMES.notificationSweepAlarm),
      alarmDescription:
        'notification-sweep failed, or did not run, in each of the last 3 five-minute periods (NFR-029, CD-2 A).',
      metric: reminders.sweep.fn.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }),
      threshold: 1,
      comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 3,
      datapointsToAlarm: 3,
      treatMissingData: TreatMissingData.BREACHING,
    });
    this.notificationSweepAlarm.addAlarmAction(new SnsAction(topic));

    // --- Dashboard ---------------------------------------------------------------------------
    const avMetricsNamespace = avNamespace(config.envName);
    const avService = { service: AV_METRICS_SERVICE };
    const avScan = (status: string): Metric =>
      new Metric({
        namespace: avMetricsNamespace,
        metricName: AvMetric.SCAN_RESULT,
        dimensionsMap: { ...avService, [SCAN_STATUS_DIMENSION]: status },
        statistic: 'Sum',
        period: Duration.minutes(5),
        label: status,
      });
    const platformFn = this.api.platformFunction.fn;
    const queue = this.data.malwareScan.queue;
    const widget = (title: string, left: IMetric[], width = 8): GraphWidget =>
      new GraphWidget({ title, left, width, height: 6 });

    this.dashboard = new Dashboard(this, 'PlatformDashboard', {
      dashboardName: resourceName(config, OBSERVABILITY_NAMES.dashboard),
      defaultInterval: Duration.hours(6),
      periodOverride: PeriodOverride.AUTO,
    });
    this.dashboard.addWidgets(
      new TextWidget({
        markdown: `# Truffe ${config.envName} platform\nAPI, platform function, malware scan (PFR-019).`,
        width: 24,
        height: 2,
      }),
    );
    this.dashboard.addWidgets(
      widget('API requests', [requests.with({ label: 'Requests' })]),
      widget('API 4xx', [httpApi.metricClientError({ period, statistic: 'Sum', label: '4xx' })]),
      widget('API 5xx', [serverErrors.with({ label: '5xx' })]),
    );
    this.dashboard.addWidgets(
      widget('API latency p95 / p99 (ms)', [
        httpApi.metricLatency({ period, statistic: 'p95', label: 'p95' }),
        httpApi.metricLatency({ period, statistic: 'p99', label: 'p99' }),
      ]),
      widget('API 5xx rate (%)', [errorRate]),
      new AlarmStatusWidget({
        title: 'Alarms',
        alarms: [
          this.api5xxAlarm,
          this.identityErrorsAlarm,
          this.accountErrorsAlarm,
          this.petsFailedAlarm,
          this.notificationSweepAlarm,
          ...this.data.malwareScan.alarms.alarms,
        ],
        width: 8,
        height: 6,
      }),
    );
    this.dashboard.addWidgets(
      widget('api-platform errors', [platformFn.metricErrors({ period, statistic: 'Sum' })], 12),
      widget(
        'api-platform duration (ms)',
        [
          platformFn.metricDuration({ period, statistic: 'Average', label: 'average' }),
          platformFn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
        ],
        12,
      ),
    );
    this.dashboard.addWidgets(
      widget('AV scans by result', [
        avScan(ScanStatus.CLEAN),
        avScan(ScanStatus.INFECTED),
        avScan(ScanStatus.ERROR),
      ]),
      widget('AV queue depth and age', [
        queue.metricApproximateNumberOfMessagesVisible({ period, statistic: 'Maximum' }),
        queue.metricApproximateAgeOfOldestMessage({ period, statistic: 'Maximum' }),
      ]),
      widget('AV definitions age (hours)', [
        new Metric({
          namespace: avMetricsNamespace,
          metricName: AvMetric.DEFINITIONS_AGE_HOURS,
          dimensionsMap: avService,
          statistic: 'Maximum',
          period: Duration.hours(1),
          label: 'definitions age',
        }),
      ]),
    );

    // Identity (001): errors/duration per function and Logs Insights counts (plan D12: no new
    // custom metric in dev; sign-ups and locks are structured log lines).
    const triggers = this.auth.triggers.functions;
    this.dashboard.addWidgets(
      widget(
        'identity function errors',
        identityFns.map((f) =>
          f.fn.metricErrors({
            period,
            statistic: 'Sum',
            label: f.functionName.replace(/^truffe-pet-health-[a-z]+-/, ''),
          }),
        ),
        12,
      ),
      widget(
        'identity function duration p95 (ms)',
        identityFns.map((f) =>
          f.fn.metricDuration({
            period,
            statistic: 'p95',
            label: f.functionName.replace(/^truffe-pet-health-[a-z]+-/, ''),
          }),
        ),
        12,
      ),
    );
    this.dashboard.addWidgets(
      new LogQueryWidget({
        title: 'identity sign-ups (profiles created)',
        logGroupNames: [triggers['post-confirmation'].logGroup.logGroupName],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "PROFILE_CREATION_DONE"',
          'stats count(*) as signUps by bin(1h)',
        ],
        view: LogQueryVisualizationType.BAR,
        width: 12,
        height: 6,
      }),
      new LogQueryWidget({
        title: 'identity sign-in locks',
        logGroupNames: [triggers['pre-auth'].logGroup.logGroupName],
        queryLines: [
          'fields @timestamp, message',
          'filter message like /sign-in denied/',
          'stats count(*) as locks by bin(1h)',
        ],
        view: LogQueryVisualizationType.BAR,
        width: 12,
        height: 6,
      }),
    );

    // Account (002): purge executions, export worker duration, job outcome (structured logs).
    this.dashboard.addWidgets(
      widget('account-purge executions', [
        account.stateMachine.metricStarted({ period, statistic: 'Sum', label: 'started' }),
        account.stateMachine.metricSucceeded({ period, statistic: 'Sum', label: 'succeeded' }),
        account.stateMachine.metricFailed({ period, statistic: 'Sum', label: 'failed' }),
        account.stateMachine.metricTimedOut({ period, statistic: 'Sum', label: 'timed out' }),
      ]),
      widget('export-worker duration (ms)', [
        account.exportWorker.fn.metricDuration({ period, statistic: 'Average', label: 'average' }),
        account.exportWorker.fn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
      ]),
      new LogQueryWidget({
        title: 'account-jobs outcome (log lines by level)',
        logGroupNames: [account.jobs.logGroup.logGroupName],
        queryLines: ['fields @timestamp, level', 'stats count(*) as lines by level, bin(1d)'],
        view: LogQueryVisualizationType.BAR,
        width: 8,
        height: 6,
      }),
    );

    // Pets (003): api-pets latency and errors, doc-processor duration and errors, pet-purge executions,
    // pets-failed depth (widgets are free; structured log outcomes instead of custom metrics).
    const pets = props.workflows.petFlows;
    const petsApiFn = this.api.petsFunction.fn;
    this.dashboard.addWidgets(
      widget('api-pets latency p95 (ms)', [
        petsApiFn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
        petsApiFn.metricDuration({ period, statistic: 'Average', label: 'average' }),
      ]),
      widget('api-pets errors and throttles', [
        petsApiFn.metricErrors({ period, statistic: 'Sum', label: 'errors' }),
        petsApiFn.metricThrottles({ period, statistic: 'Sum', label: 'throttles' }),
      ]),
      widget('doc-processor duration (ms)', [
        pets.docProcessor.fn.metricDuration({ period, statistic: 'Average', label: 'average' }),
        pets.docProcessor.fn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
      ]),
    );
    this.dashboard.addWidgets(
      widget('doc-processor errors', [
        pets.docProcessor.fn.metricErrors({ period, statistic: 'Sum', label: 'errors' }),
        pets.docProcessor.fn.metricThrottles({ period, statistic: 'Sum', label: 'throttles' }),
      ]),
      widget('pet-purge executions', [
        pets.stateMachine.metricStarted({ period, statistic: 'Sum', label: 'started' }),
        pets.stateMachine.metricSucceeded({ period, statistic: 'Sum', label: 'succeeded' }),
        pets.stateMachine.metricFailed({ period, statistic: 'Sum', label: 'failed' }),
        pets.stateMachine.metricTimedOut({ period, statistic: 'Sum', label: 'timed out' }),
      ]),
      widget('pets-failed depth', [
        pets.failedQueue.metricApproximateNumberOfMessagesVisible({
          period,
          statistic: 'Maximum',
          label: 'visible',
        }),
      ]),
    );

    // Reminders (004): sweep duration, errors and invocations, ses-events errors, notifications-failed
    // depth (widgets are free; structured log outcomes instead of custom metrics).
    const sweepFn = reminders.sweep.fn;
    const sesEventsFn = reminders.sesEvents.fn;
    this.dashboard.addWidgets(
      widget('notification-sweep duration (ms)', [
        sweepFn.metricDuration({ period, statistic: 'Average', label: 'average' }),
        sweepFn.metricDuration({ period, statistic: 'Maximum', label: 'max' }),
      ]),
      widget('notification-sweep invocations and errors', [
        sweepFn.metricInvocations({ period, statistic: 'Sum', label: 'invocations' }),
        sweepFn.metricErrors({ period, statistic: 'Sum', label: 'errors' }),
      ]),
      widget('ses-events errors', [
        sesEventsFn.metricErrors({ period, statistic: 'Sum', label: 'errors' }),
        sesEventsFn.metricInvocations({ period, statistic: 'Sum', label: 'invocations' }),
      ]),
    );
    this.dashboard.addWidgets(
      widget('notifications-failed depth', [
        reminders.failedQueue.metricApproximateNumberOfMessagesVisible({
          period,
          statistic: 'Maximum',
          label: 'visible',
        }),
      ]),
    );

    // api-reminders (004, R-12): errors, invocations and duration of the reminders API function.
    const remindersApiFn = this.api.remindersFunction.fn;
    this.dashboard.addWidgets(
      widget('api-reminders errors', [
        remindersApiFn.metricErrors({ period, statistic: 'Sum', label: 'errors' }),
      ]),
      widget('api-reminders invocations', [
        remindersApiFn.metricInvocations({ period, statistic: 'Sum', label: 'invocations' }),
      ]),
      widget('api-reminders duration (ms)', [
        remindersApiFn.metricDuration({ period, statistic: 'Average', label: 'average' }),
        remindersApiFn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
      ]),
    );

    // api-records (005): widgets only, no new alarm.
    const recordsApiFn = this.api.recordsFunction.fn;
    this.dashboard.addWidgets(
      widget('api-records errors', [
        recordsApiFn.metricErrors({ period, statistic: 'Sum', label: 'errors' }),
      ]),
      widget('api-records invocations', [
        recordsApiFn.metricInvocations({ period, statistic: 'Sum', label: 'invocations' }),
      ]),
      widget('api-records duration (ms)', [
        recordsApiFn.metricDuration({ period, statistic: 'Average', label: 'average' }),
        recordsApiFn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
      ]),
    );

    // api-documents and api-contacts (006): widgets only, no new alarm and no new metric.
    for (const [label, fn] of [
      ['api-documents', this.api.documentsFunction.fn],
      ['api-contacts', this.api.contactsFunction.fn],
    ] as const) {
      this.dashboard.addWidgets(
        widget(`${label} errors`, [fn.metricErrors({ period, statistic: 'Sum', label: 'errors' })]),
        widget(`${label} invocations`, [
          fn.metricInvocations({ period, statistic: 'Sum', label: 'invocations' }),
        ]),
        widget(`${label} duration (ms)`, [
          fn.metricDuration({ period, statistic: 'Average', label: 'average' }),
          fn.metricDuration({ period, statistic: 'p95', label: 'p95' }),
        ]),
      );
    }

    // Imports (007, NFR-029): one Logs Insights widget over the structured log events (no alarm, no custom metric,
    // CD-4). Ids, outcomes and counts only: the logs hold no extracted value (CL-32).
    this.dashboard.addWidgets(
      new LogQueryWidget({
        title: 'imports finished (ImportFinished log events)',
        logGroupNames: [props.workflows.importFlows.worker.logGroup.logGroupName],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "ImportFinished"',
          'stats count(*) as finished by bin(1h)',
        ],
        view: LogQueryVisualizationType.BAR,
        width: 12,
        height: 6,
      }),
    );

    // AI governance (008, NFR-029): one Logs Insights query widget over the structured log events (no alarm, no custom
    // metric, no metric filter: CD-1 and CD-2 are off). Ids, months and outcomes only.
    this.dashboard.addWidgets(
      new LogQueryWidget({
        title: 'AI governance (AiSpendThresholdCrossed, AiConfigActiveModelInvalid)',
        logGroupNames: [
          props.workflows.importFlows.worker.logGroup.logGroupName,
          this.api.importsFunction.logGroup.logGroupName,
          this.api.adminFunction.logGroup.logGroupName,
        ],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "AiSpendThresholdCrossed" or message = "AiConfigActiveModelInvalid"',
          'stats count(*) as events by message, bin(1d)',
        ],
        view: LogQueryVisualizationType.TABLE,
        width: 12,
        height: 6,
      }),
    );

    // Rules engine (009, CD-2 OFF): one free Logs Insights widget over the structured log events (no alarm, no custom
    // metric, no metric filter). Ids, rule codes and counts only.
    this.dashboard.addWidgets(
      new LogQueryWidget({
        title:
          'Rules (RulesStalenessChecked, RulesStaleNoRecipient, RabiesEvaluationFailed, RulesContentInvalid)',
        logGroupNames: [
          this.api.rulesJob.logGroup.logGroupName,
          this.api.rulesFunction.logGroup.logGroupName,
          this.api.recordsFunction.logGroup.logGroupName,
          this.api.remindersFunction.logGroup.logGroupName,
        ],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "RulesStalenessChecked" or message = "RulesStaleNoRecipient" or message = "RabiesEvaluationFailed" or message = "RulesContentInvalid"',
          'stats count(*) as events by message, bin(1d)',
        ],
        view: LogQueryVisualizationType.TABLE,
        width: 12,
        height: 6,
      }),
    );

    // Travel readiness (010, CD-3 OFF): one free Logs Insights widget over the structured log events (no alarm, no
    // custom metric, no metric filter). Ids, codes and counts only.
    this.dashboard.addWidgets(
      new LogQueryWidget({
        title:
          'Travel (TripReevaluated, TripFanoutProgress, TripReevaluationFailed, TravelCheckFailed, DashboardTripsFailed)',
        logGroupNames: [
          this.api.tripReevaluator.logGroup.logGroupName,
          this.api.travelFunction.logGroup.logGroupName,
          this.api.remindersFunction.logGroup.logGroupName,
        ],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "TripReevaluated" or message = "TripFanoutProgress" or message = "TripReevaluationFailed" or message = "TravelCheckFailed" or message = "DashboardTripsFailed"',
          'stats count(*) as events by message, bin(1d)',
        ],
        view: LogQueryVisualizationType.TABLE,
        width: 12,
        height: 6,
      }),
    );

    // Launch readiness (011, CL-33): free Logs Insights widgets, no alarm, no custom metric, no metric filter.
    this.dashboard.addWidgets(
      new LogQueryWidget({
        title: 'Health summary PDF (SummaryGenerated, SummaryFailed, RateLimitStoreUnavailable)',
        logGroupNames: [this.api.reportsFunction.logGroup.logGroupName],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "SummaryGenerated" or message = "SummaryFailed" or message = "RateLimitStoreUnavailable"',
          'stats count(*) as events by message, bin(1d)',
        ],
        view: LogQueryVisualizationType.TABLE,
        width: 12,
        height: 6,
      }),
      new LogQueryWidget({
        title: 'Metrics aggregator (MetricsBatchAggregated, metric write and read failures)',
        logGroupNames: [this.api.metricsAggregator.logGroup.logGroupName],
        queryLines: [
          'fields @timestamp, message',
          'filter message = "MetricsBatchAggregated" or message = "MetricWriteFailed" or message = "MetricMarkerFailed" or message = "MetricStreamRecordUnreadable" or message = "MetricCollectionWriteFailed" or message = "MetricCollectionReadFailed"',
          'stats count(*) as events by message, bin(1d)',
        ],
        view: LogQueryVisualizationType.TABLE,
        width: 12,
        height: 6,
      }),
    );

    // --- Launch alarms (011 T031, CD-6): flags all false in the committed config => 0 alarms, 0 filters ---
    this.launchAlarms = new LaunchAlarms(this, 'LaunchAlarms', {
      config,
      alarmTopic: topic,
      importWorkerLogGroup: props.workflows.importFlows.worker.logGroup,
      tripReevaluator: this.api.tripReevaluator.fn,
      tripFailureQueue: this.api.tripFailedQueue,
      docProcessor: props.workflows.petFlows.docProcessor.fn,
      doseChainLogGroup: reminders.sweep.logGroup,
      rulesStalenessJob: this.api.rulesJob.fn,
      metricsAggregator: this.api.metricsAggregator.fn,
    });

    // --- Budgets (NFR-031) -------------------------------------------------------------------
    const subscribers: CfnBudget.SubscriberProperty[] = [
      { subscriptionType: 'SNS', address: topic.topicArn },
      ...(config.alarmEmail === undefined
        ? []
        : [{ subscriptionType: 'EMAIL', address: config.alarmEmail }]),
    ];
    const notifications: CfnBudget.NotificationWithSubscribersProperty[] = BUDGET_THRESHOLDS.map(
      (threshold) => ({
        notification: {
          notificationType: 'ACTUAL',
          comparisonOperator: 'GREATER_THAN',
          threshold,
          thresholdType: 'PERCENTAGE',
        },
        subscribers,
      }),
    );
    this.envBudget = new CfnBudget(this, 'EnvBudget', {
      budget: {
        budgetName: resourceName(config, OBSERVABILITY_NAMES.envBudget),
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: config.budgetUsd, unit: 'USD' },
        costFilters: { TagKeyValue: [environmentTagFilter(config.envName)] },
      },
      notificationsWithSubscribers: notifications,
    });
    if (config.accountBudgetUsd !== undefined) {
      this.accountBudget = new CfnBudget(this, 'AccountBudget', {
        budget: {
          budgetName: resourceName(config, OBSERVABILITY_NAMES.accountBudget),
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: config.accountBudgetUsd, unit: 'USD' },
        },
        notificationsWithSubscribers: notifications,
      });
    }
  }
}
