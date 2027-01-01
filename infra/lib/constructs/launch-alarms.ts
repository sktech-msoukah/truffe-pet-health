// 011 launch alarms (T031, NFR-029, CD-6, D12): the 8 alarm groups (a)-(h) of plan CD-6, each created ONLY
// when `config.alarms.<name>.enabled` is true. The committed config keeps every flag false (owner decides
// at the end, OA-8), so the committed synth has 0 alarms and 0 metric filters from this construct.
// The construct takes the resources it observes as optional props; a flag set to true without its source
// throws at synth time. Metric filter patterns are exported constants: confirm them against the emitting
// log lines when the owner flips a flag. Alarms reuse the Foundation alarm topic.
// [NFR-029] [FR-206]
import { Duration } from 'aws-cdk-lib';
import {
  Alarm,
  ComparisonOperator,
  MathExpression,
  Metric,
  TreatMissingData,
  type AlarmProps,
} from 'aws-cdk-lib/aws-cloudwatch';
import { SnsAction } from 'aws-cdk-lib/aws-cloudwatch-actions';
import type { IFunction } from 'aws-cdk-lib/aws-lambda';
import { FilterPattern, MetricFilter, type ILogGroup } from 'aws-cdk-lib/aws-logs';
import type { ITopic } from 'aws-cdk-lib/aws-sns';
import type { IQueue } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { resourceName } from '../naming.ts';

/** Short names (`truffe-pet-health-<env>-<name>`) of the launch alarms. */
export const LAUNCH_ALARM_RESOURCE_NAMES = {
  aiFailureRate: 'ai-import-failure-rate',
  aiSpend80: 'ai-spend-80-percent',
  sesBounce: 'ses-bounce-rate',
  sesComplaint: 'ses-complaint-rate',
  tripReevaluator: 'trip-reevaluator-failures',
  docProcessorThrottle: 'doc-processor-throttles',
  doseChain: 'dose-chain-stuck',
  rulesStaleness: 'rules-staleness-job-failed',
  metricsAggregatorErrors: 'metrics-aggregator-errors',
  metricsAggregatorIteratorAge: 'metrics-aggregator-iterator-age',
} as const;

/** Log filter patterns and custom metrics (only created with their flag). */
export const LAUNCH_METRICS = {
  namespacePrefix: 'truffe-pet-health',
  /** services/api/src/imports/worker/handler.ts:125 `logger.info('ImportFinished', { status, ... })`. */
  aiImportFinished: { name: 'AiImportFinished', pattern: '{ $.message = "ImportFinished" }' },
  /** Same line with `status` = `failed` (handler.ts:125, status from FinishSummary.outcome). */
  aiImportFailed: {
    name: 'AiImportFailed',
    pattern: '{ $.message = "ImportFinished" && $.status = "failed" }',
  },
  /** services/api/src/imports/ai/spend.ts:146 `logger.warn('AiSpendThresholdCrossed', { threshold: 80 | 100 })`. */
  aiSpendPercent: {
    name: 'AiSpendThresholdReached',
    pattern: '{ $.message = "AiSpendThresholdCrossed" }',
    value: '$.threshold',
  },
  /** services/api/src/notifications/sender.ts:427 `logger.error('dose chain step failed', { event: 'DoseChainAdvanced', outcome: 'error', ... })` (CR-2). */
  doseChainStuck: {
    name: 'DoseChainStuck',
    pattern: '{ $.event = "DoseChainAdvanced" && $.outcome = "error" }',
  },
} as const;

/** Thresholds and periods (plan CD-6). */
export const LAUNCH_ALARM_SETTINGS = {
  aiFailurePercent: 10,
  aiFailurePeriod: Duration.hours(1),
  aiSpendPercent: 80,
  aiSpendPeriod: Duration.hours(1),
  /** SES reputation rates are fractions: 2 % bounce, 0.1 % complaint. */
  sesBounceRate: 0.02,
  sesComplaintRate: 0.001,
  sesPeriod: Duration.hours(1),
  tripPeriod: Duration.minutes(5),
  throttlePeriod: Duration.minutes(5),
  dosePeriod: Duration.minutes(15),
  rulesPeriod: Duration.days(1),
  aggregatorPeriod: Duration.minutes(5),
  /** Iterator age above 15 minutes (milliseconds). */
  iteratorAgeThresholdMs: 900_000,
} as const;

export interface LaunchAlarmsProps {
  readonly config: ResolvedConfig;
  readonly alarmTopic: ITopic;
  /** (a) and (b): log group of the import worker (emits the AI lines). */
  readonly importWorkerLogGroup?: ILogGroup;
  /** (d) */
  readonly tripReevaluator?: IFunction;
  readonly tripFailureQueue?: IQueue;
  /** (e) */
  readonly docProcessor?: IFunction;
  /** (f) log group that emits the dose-chain line. */
  readonly doseChainLogGroup?: ILogGroup;
  /** (g) rules-staleness job function. */
  readonly rulesStalenessJob?: IFunction;
  /** (h) */
  readonly metricsAggregator?: IFunction;
}

export class LaunchAlarms extends Construct {
  public readonly alarms: Alarm[] = [];

  public constructor(scope: Construct, id: string, props: LaunchAlarmsProps) {
    super(scope, id);
    const { config, alarmTopic } = props;
    const flags = config.alarms;
    const namespace = `${LAUNCH_METRICS.namespacePrefix}/${config.envName}/launch`;
    const action = new SnsAction(alarmTopic);
    const need = <T>(value: T | undefined, flag: string, what: string): T => {
      if (value === undefined)
        throw new Error(`alarms.${flag}.enabled is true but ${what} was not provided`);
      return value;
    };
    const make = (
      alarmId: string,
      name: string,
      description: string,
      alarmProps: Omit<AlarmProps, 'alarmName' | 'alarmDescription'>,
    ): Alarm => {
      const alarm = new Alarm(this, alarmId, {
        ...alarmProps,
        alarmName: resourceName(config, name),
        alarmDescription: description,
      });
      alarm.addAlarmAction(action);
      this.alarms.push(alarm);
      return alarm;
    };
    const filter = (
      filterId: string,
      logGroup: ILogGroup,
      def: { readonly name: string; readonly pattern: string; readonly value?: string },
    ): Metric => {
      new MetricFilter(this, filterId, {
        logGroup,
        filterPattern: FilterPattern.literal(def.pattern),
        metricNamespace: namespace,
        metricName: def.name,
        metricValue: def.value ?? '1',
        ...(def.value === undefined && { defaultValue: 0 }),
      });
      return new Metric({ namespace, metricName: def.name });
    };

    if (flags.aiFailureRate.enabled) {
      const logGroup = need(props.importWorkerLogGroup, 'aiFailureRate', 'importWorkerLogGroup');
      const period = LAUNCH_ALARM_SETTINGS.aiFailurePeriod;
      const started = filter('AiImportFinishedFilter', logGroup, LAUNCH_METRICS.aiImportFinished);
      const failed = filter('AiImportFailedFilter', logGroup, LAUNCH_METRICS.aiImportFailed);
      make(
        'AiFailureRate',
        LAUNCH_ALARM_RESOURCE_NAMES.aiFailureRate,
        'AI import failure rate (ImportFinished failed / finished) above 10 % over 1 hour (CD-6 a).',
        {
          metric: new MathExpression({
            expression: 'IF(started > 0, 100 * failed / started, 0)',
            period,
            usingMetrics: {
              started: started.with({ statistic: 'Sum', period }),
              failed: failed.with({ statistic: 'Sum', period }),
            },
          }),
          threshold: LAUNCH_ALARM_SETTINGS.aiFailurePercent,
          comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.aiSpend80.enabled) {
      const logGroup = need(props.importWorkerLogGroup, 'aiSpend80', 'importWorkerLogGroup');
      const spend = filter('AiSpendPercentFilter', logGroup, LAUNCH_METRICS.aiSpendPercent);
      make(
        'AiSpend80',
        LAUNCH_ALARM_RESOURCE_NAMES.aiSpend80,
        'AI spend at or above 80 % of the cap (CD-6 b).',
        {
          metric: spend.with({ statistic: 'Maximum', period: LAUNCH_ALARM_SETTINGS.aiSpendPeriod }),
          threshold: LAUNCH_ALARM_SETTINGS.aiSpendPercent,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.sesReputation.enabled) {
      const ses = (metricName: string): Metric =>
        new Metric({
          namespace: 'AWS/SES',
          metricName,
          statistic: 'Maximum',
          period: LAUNCH_ALARM_SETTINGS.sesPeriod,
        });
      make(
        'SesBounce',
        LAUNCH_ALARM_RESOURCE_NAMES.sesBounce,
        'SES bounce rate above 2 % (CD-6 c, only with CD-7).',
        {
          metric: ses('Reputation.BounceRate'),
          threshold: LAUNCH_ALARM_SETTINGS.sesBounceRate,
          comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
      make(
        'SesComplaint',
        LAUNCH_ALARM_RESOURCE_NAMES.sesComplaint,
        'SES complaint rate above 0.1 % (CD-6 c, only with CD-7).',
        {
          metric: ses('Reputation.ComplaintRate'),
          threshold: LAUNCH_ALARM_SETTINGS.sesComplaintRate,
          comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.tripReevaluator.enabled) {
      const fn = need(props.tripReevaluator, 'tripReevaluator', 'tripReevaluator');
      const queue = need(props.tripFailureQueue, 'tripReevaluator', 'tripFailureQueue');
      const period = LAUNCH_ALARM_SETTINGS.tripPeriod;
      make(
        'TripReevaluator',
        LAUNCH_ALARM_RESOURCE_NAMES.tripReevaluator,
        'Trip re-evaluator errors or messages in its failure queue (CD-6 d).',
        {
          metric: new MathExpression({
            expression: 'FILL(errors, 0) + FILL(visible, 0)',
            period,
            usingMetrics: {
              errors: fn.metricErrors({ period, statistic: 'Sum' }),
              visible: queue.metricApproximateNumberOfMessagesVisible({
                period,
                statistic: 'Maximum',
              }),
            },
          }),
          threshold: 1,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.docProcessorThrottle.enabled) {
      const fn = need(props.docProcessor, 'docProcessorThrottle', 'docProcessor');
      make(
        'DocProcessorThrottle',
        LAUNCH_ALARM_RESOURCE_NAMES.docProcessorThrottle,
        'doc-processor throttled invocations (CD-6 e).',
        {
          metric: fn.metricThrottles({
            period: LAUNCH_ALARM_SETTINGS.throttlePeriod,
            statistic: 'Sum',
          }),
          threshold: 1,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.doseChain.enabled) {
      const logGroup = need(props.doseChainLogGroup, 'doseChain', 'doseChainLogGroup');
      const stuck = filter('DoseChainStuckFilter', logGroup, LAUNCH_METRICS.doseChainStuck);
      make(
        'DoseChain',
        LAUNCH_ALARM_RESOURCE_NAMES.doseChain,
        'Dose reminder chain stuck (CD-6 f).',
        {
          metric: stuck.with({ statistic: 'Sum', period: LAUNCH_ALARM_SETTINGS.dosePeriod }),
          threshold: 1,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.rulesStaleness.enabled) {
      const fn = need(props.rulesStalenessJob, 'rulesStaleness', 'rulesStalenessJob');
      make(
        'RulesStaleness',
        LAUNCH_ALARM_RESOURCE_NAMES.rulesStaleness,
        'Rules-staleness job failed (CD-6 g).',
        {
          metric: fn.metricErrors({ period: LAUNCH_ALARM_SETTINGS.rulesPeriod, statistic: 'Sum' }),
          threshold: 1,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }

    if (flags.metricsAggregator.enabled) {
      const fn = need(props.metricsAggregator, 'metricsAggregator', 'metricsAggregator');
      const period = LAUNCH_ALARM_SETTINGS.aggregatorPeriod;
      make(
        'MetricsAggregatorErrors',
        LAUNCH_ALARM_RESOURCE_NAMES.metricsAggregatorErrors,
        'metrics-aggregator errors (CD-6 h).',
        {
          metric: fn.metricErrors({ period, statistic: 'Sum' }),
          threshold: 1,
          comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
      make(
        'MetricsAggregatorIteratorAge',
        LAUNCH_ALARM_RESOURCE_NAMES.metricsAggregatorIteratorAge,
        'metrics-aggregator stream iterator age above 15 minutes (CD-6 h).',
        {
          metric: new Metric({
            namespace: 'AWS/Lambda',
            metricName: 'IteratorAge',
            dimensionsMap: { FunctionName: fn.functionName },
            statistic: 'Maximum',
            period,
          }),
          threshold: LAUNCH_ALARM_SETTINGS.iteratorAgeThresholdMs,
          comparisonOperator: ComparisonOperator.GREATER_THAN_THRESHOLD,
          evaluationPeriods: 1,
          treatMissingData: TreatMissingData.NOT_BREACHING,
        },
      );
    }
  }
}
