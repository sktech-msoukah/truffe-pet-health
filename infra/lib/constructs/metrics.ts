// 011 operations metrics aggregator, infrastructure (T030, CD-1): `metrics-aggregator`, its stream mapping and the
// `metrics-aggregation-failed` queue. [FR-206] [NFR-013] [NFR-029] [NFR-031]
//
// - 256 MB / 60 s, 30-day log group (AppFunction), no reserved or provisioned concurrency.
// - Second consumer of the main table stream (the first is `trip-reevaluator`): the 4 filter patterns of data-model §4,
//   batch and window from config (`metrics.aggregator`), bisect on error, partial batch responses, 5 retries, 24 h max
//   record age, failures to the queue. The mapping exists only when `metrics.aggregator.enabled`; the function, its
//   grants and the queue stay either way. The queue has no consumer and no alarm (CD-6 OFF).
// - Grants by exact `addToRolePolicy` statements (iam-precheck section 2): `METRICS#*` (read, update, put the
//   collection marker), `USER#*` (counter markers, the `mVerifiedAt` transaction with a PROFILE ConditionCheck, and the
//   `COUNTERS` read). `TransactWriteItems` has no IAM action of its own: the per-item actions authorise it. No Query,
//   no Scan, no index, no S3, no CloudWatch metric (Global rules).
import { Duration } from 'aws-cdk-lib';
import { Table } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import {
  CfnEventSourceMapping,
  FilterCriteria,
  FilterRule,
  StartingPosition,
} from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource, SqsDlq } from 'aws-cdk-lib/aws-lambda-event-sources';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { resourceName } from '../naming.ts';
import { AppFunction } from './app-function.ts';

export const AGGREGATOR_FUNCTION_NAME = 'metrics-aggregator';
export const AGGREGATOR_MEMORY_MB = 256;
export const AGGREGATOR_TIMEOUT_SECONDS = 60;
export const METRICS_NAMES = { failedQueue: 'metrics-aggregation-failed' } as const;

export const AGGREGATOR_METRICS_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:UpdateItem',
  'dynamodb:PutItem',
] as const;
export const AGGREGATOR_METRICS_LEADING_KEYS = ['METRICS#*'] as const;
export const AGGREGATOR_USER_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:UpdateItem',
  'dynamodb:ConditionCheckItem',
] as const;
export const AGGREGATOR_USER_LEADING_KEYS = ['USER#*'] as const;

/** Sids asserted by `infra/test/metrics.test.ts`. */
export const AGGREGATOR_SIDS = { metrics: 'MetricsItems', users: 'UserMarkers' } as const;

/** Stream filters of data-model §4 (4 of the 5 allowed per mapping), verbatim. */
export function aggregatorFilters(): FilterCriteria[] {
  return [
    FilterCriteria.filter({
      eventName: FilterRule.or('INSERT'),
      dynamodb: {
        NewImage: {
          entityType: { S: FilterRule.or('Pet', 'DataExport', 'DeletionEvidence', 'HealthRecord') },
        },
      },
    }),
    FilterCriteria.filter({
      eventName: FilterRule.or('INSERT', 'MODIFY'),
      dynamodb: {
        NewImage: {
          entityType: {
            S: FilterRule.or(
              'UserProfile',
              'UserActivity',
              'Import',
              'ExtractionProposal',
              'TravelPlan',
              'ReminderOccurrence',
              'SentMarker',
            ),
          },
        },
      },
    }),
    FilterCriteria.filter({
      eventName: FilterRule.or('MODIFY'),
      dynamodb: {
        NewImage: {
          entityType: { S: FilterRule.or('NotificationEntry') },
          status: { S: FilterRule.or('sent') },
        },
      },
    }),
    // Removals by the service (TTL) have no principalId: excluded here and again in code.
    FilterCriteria.filter({
      eventName: FilterRule.or('REMOVE'),
      userIdentity: { principalId: FilterRule.notExists() },
      dynamodb: {
        OldImage: { entityType: { S: FilterRule.or('UserProfile', 'Pet', 'ReminderOccurrence') } },
      },
    }),
  ];
}

export interface MetricsProps {
  readonly config: ResolvedConfig;
  /** The main table (its stream feeds the mapping). */
  readonly mainTable: Table;
}

/** `metrics-aggregator`, the CD-1 mapping and the failure queue (Api stack). */
export class Metrics extends Construct {
  public readonly aggregator: AppFunction;
  public readonly failedQueue: Queue;

  public constructor(scope: Construct, id: string, props: MetricsProps) {
    super(scope, id);
    const { config, mainTable } = props;
    const tableArn = mainTable.tableArn;
    const leading = (keys: readonly string[]): Record<string, Record<string, unknown>> => ({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });

    this.failedQueue = new Queue(this, 'MetricsAggregationFailedQueue', {
      queueName: resourceName(config, METRICS_NAMES.failedQueue),
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    this.aggregator = new AppFunction(this, 'Aggregator', {
      config,
      name: AGGREGATOR_FUNCTION_NAME,
      metricsContext: 'Metrics',
      entry: 'services/api/src/metrics/aggregator.ts',
      memorySize: AGGREGATOR_MEMORY_MB,
      timeout: Duration.seconds(AGGREGATOR_TIMEOUT_SECONDS),
      description: 'Aggregates operations metrics from the main table stream (011).',
      environment: { MAIN_TABLE_NAME: mainTable.tableName },
    });
    const fn = this.aggregator.fn;
    fn.addToRolePolicy(
      new PolicyStatement({
        sid: AGGREGATOR_SIDS.metrics,
        effect: Effect.ALLOW,
        actions: [...AGGREGATOR_METRICS_ACTIONS],
        resources: [tableArn],
        conditions: leading(AGGREGATOR_METRICS_LEADING_KEYS),
      }),
    );
    fn.addToRolePolicy(
      new PolicyStatement({
        sid: AGGREGATOR_SIDS.users,
        effect: Effect.ALLOW,
        actions: [...AGGREGATOR_USER_ACTIONS],
        resources: [tableArn],
        conditions: leading(AGGREGATOR_USER_LEADING_KEYS),
      }),
    );

    // --- CD-1 stream mapping (flag) --------------------------------------------------------------------
    const flags = config.metrics.aggregator;
    if (flags.enabled) {
      const tableStreamArn = mainTable.tableStreamArn;
      if (tableStreamArn === undefined)
        throw new Error('The main table has no stream (data-model §1.1).');
      const streamSource = Table.fromTableAttributes(this, 'MainTableStream', {
        tableArn,
        tableStreamArn,
      });
      fn.addEventSource(
        new DynamoEventSource(streamSource, {
          startingPosition: StartingPosition.LATEST,
          batchSize: flags.batchSize,
          maxBatchingWindow: Duration.seconds(flags.batchWindowSeconds),
          bisectBatchOnError: true,
          reportBatchItemFailures: true,
          retryAttempts: 5,
          maxRecordAge: Duration.hours(24),
          parallelizationFactor: 1,
          onFailure: new SqsDlq(this.failedQueue),
          filters: aggregatorFilters(),
        }),
      );
      // Lambda checks the function role at CreateEventSourceMapping: order the mapping after the default policy.
      const policy = fn.role?.node.tryFindChild('DefaultPolicy');
      if (policy === undefined) throw new Error('metrics-aggregator has no default policy.');
      const mappings = fn.node
        .findAll()
        .filter((c): c is CfnEventSourceMapping => c instanceof CfnEventSourceMapping);
      for (const mapping of mappings) mapping.node.addDependency(policy);
    }
  }
}
