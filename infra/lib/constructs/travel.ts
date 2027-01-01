// 010 travel readiness, infrastructure (T030): `api-travel` (9 routes), `trip-reevaluator`, the CD-1 stream mapping,
// the self-invoke async config and the `trip-reevaluation-failed` queue. [NFR-004] [NFR-013] [NFR-020] [NFR-031]
//
// - `api-travel`: 512 MB / 10 s, 30-day log group (AppFunction), no reserved or provisioned concurrency.
// - `trip-reevaluator`: 512 MB / 300 s. One function for the stream batches and the publication fan-out runs
//   (asynchronous self-invoke). The stream mapping (4 filters of data-model §5) exists only when
//   `travel.reevaluator.enabled` (CD-1); the function, its grants and the queue stay either way.
// - Permissions only through exact `addToRolePolicy` statements (iam-precheck sections 1 and 2): never
//   `table.grant*Data` (it adds `index/*` and no LeadingKeys). Table statements carry a `dynamodb:LeadingKeys`
//   allow-list and a `Null` guard. `RULES#*` is a separate read-only statement. Literal index ARNs only.
// - `TransactWriteItems` has no IAM action of its own: it is authorised by the per-item actions.
// - Owner cost rules (SC-010-006): no alarm, no custom metric, no schedule, no SQS event source mapping, no
//   concurrency setting. The queue has no consumer. The only async resources: the stream mapping, the async-invoke
//   config and the queue.
import { ArnFormat, Duration, Stack } from 'aws-cdk-lib';
import { HttpMethod, type HttpRoute } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Table } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import {
  CfnEventSourceMapping,
  FilterCriteria,
  FilterRule,
  StartingPosition,
} from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource, SqsDlq } from 'aws-cdk-lib/aws-lambda-event-sources';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import type { ResolvedConfig } from '../../config/index.ts';
import { resourceName, ssmPath } from '../naming.ts';
import type { ApiRoutes } from './api-routes.ts';
import { AppFunction } from './app-function.ts';

export const TRAVEL_FUNCTION_NAME = 'api-travel';
export const REEVALUATOR_FUNCTION_NAME = 'trip-reevaluator';
export const API_TRAVEL_MEMORY_MB = 512;
export const API_TRAVEL_TIMEOUT_SECONDS = 10;
export const REEVALUATOR_MEMORY_MB = 512;
export const REEVALUATOR_TIMEOUT_SECONDS = 300;

export const TRAVEL_NAMES = { failedQueue: 'trip-reevaluation-failed' } as const;

/** The 9 routes of `api-travel` (contracts/openapi.yaml of 010, services/api/src/travel/paths.ts), all on the JWT authorizer. */
export const TRAVEL_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/travel/coverage' },
  { method: HttpMethod.POST, path: '/v1/travel-checks' },
  { method: HttpMethod.GET, path: '/v1/travel-plans' },
  { method: HttpMethod.POST, path: '/v1/travel-plans' },
  { method: HttpMethod.GET, path: '/v1/travel-plans/{tripId}' },
  { method: HttpMethod.PUT, path: '/v1/travel-plans/{tripId}' },
  { method: HttpMethod.DELETE, path: '/v1/travel-plans/{tripId}' },
  { method: HttpMethod.GET, path: '/v1/travel-plans/{tripId}/results' },
  { method: HttpMethod.POST, path: '/v1/travel-plans/{tripId}/deadline-reminders' },
];

/** `api-travel`: user, pet and rate-limit partitions (the 004 `createSeries` writes RSER#/ROCC# on PET# and NE# on USER#). */
export const TRAVEL_API_LEADING_KEYS = ['USER#*', 'PET#*', 'RATE#*'] as const;
/** `RULES#*` is read only (the 009 catalogue readers): separate statement. */
export const TRAVEL_RULES_LEADING_KEYS = ['RULES#*'] as const;
export const TRAVEL_API_MAIN_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  // The 004 `createSeries` transaction and the trip transactions ConditionCheck PET#/META and USER#/PROFILE.
  'dynamodb:ConditionCheckItem',
] as const;
export const TRAVEL_RULES_READ_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
] as const;
/** Indexes read by `api-travel` (literal ARNs): LSI1 (`TRIP#` ranges) and LSI2 (pet partition readers). No GSI. */
export const TRAVEL_API_INDEXES = [MAIN_INDEX.LSI1, MAIN_INDEX.LSI2] as const;

/** `trip-reevaluator`: user and pet partitions, written in the owner's partition only. */
export const REEVALUATOR_LEADING_KEYS = ['USER#*', 'PET#*'] as const;
export const REEVALUATOR_MAIN_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  // The store transaction ConditionChecks PROFILE.status = active (data-model §8 invariant 4).
  'dynamodb:ConditionCheckItem',
] as const;
export const REEVALUATOR_INDEXES = [MAIN_INDEX.LSI2] as const;
/** GSI2 (KEYS_ONLY): `TRIPMONTH#` reads of the fan-out. */
export const REEVALUATOR_GSI2_ACTIONS = ['dynamodb:Query'] as const;

/** 011 direct counters (CL-12): `UpdateItem` only on `METRICS#*`, never Put, Delete or Batch (iam-precheck section 3). */
export const TRAVEL_METRICS_LEADING_KEYS = ['METRICS#*'] as const;

/** Sids asserted by `infra/test/travel.test.ts`. */
export const TRAVEL_API_SIDS = {
  metrics: 'TravelMetrics',
  main: 'TravelItems',
  rules: 'RulesRead',
  ssm: 'HmacKeys',
} as const;
export const REEVALUATOR_SIDS = {
  main: 'TripItems',
  rules: 'RulesRead',
  gsi2: 'TripMonthIndex',
  selfInvoke: 'SelfInvoke',
} as const;

/** Stream filters of data-model §5 (4 of the 5 allowed per mapping). */
export function reevaluatorFilters(): FilterCriteria[] {
  const writes = FilterRule.or('INSERT', 'MODIFY');
  return [
    FilterCriteria.filter({
      eventName: writes,
      dynamodb: {
        NewImage: { entityType: { S: FilterRule.or('PetIdentification', 'Passport', 'Pet') } },
      },
    }),
    FilterCriteria.filter({
      eventName: writes,
      dynamodb: {
        NewImage: {
          entityType: { S: FilterRule.or('HealthRecord') },
          category: { S: FilterRule.or('vaccination', 'antiparasitic') },
        },
      },
    }),
    // Removals by the service (TTL) have no principalId: excluded here and again in code (F-14).
    FilterCriteria.filter({
      eventName: FilterRule.or('REMOVE'),
      userIdentity: { principalId: FilterRule.notExists() },
      dynamodb: {
        OldImage: {
          entityType: { S: FilterRule.or('PetIdentification', 'Passport', 'HealthRecord') },
        },
      },
    }),
    FilterCriteria.filter({
      eventName: FilterRule.or('MODIFY'),
      dynamodb: { NewImage: { entityType: { S: FilterRule.or('RulesCatalog') } } },
    }),
  ];
}

export interface TravelProps {
  readonly config: ResolvedConfig;
  readonly routes: ApiRoutes;
  /** The main table (its stream feeds the mapping). */
  readonly mainTable: Table;
}

/** `api-travel`, `trip-reevaluator`, the CD-1 mapping, the async config and the failure queue (Api stack). */
export class Travel extends Construct {
  public readonly function: AppFunction;
  public readonly reevaluator: AppFunction;
  public readonly routes: readonly HttpRoute[];
  public readonly failedQueue: Queue;

  public constructor(scope: Construct, id: string, props: TravelProps) {
    super(scope, id);
    const { config, mainTable } = props;
    const stack = Stack.of(this);
    const tableArn = mainTable.tableArn;
    const indexArn = (index: string): string => `${tableArn}/index/${index}`;
    const ssmArn = (name: string): string =>
      stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) });
    const leading = (keys: readonly string[]): Record<string, Record<string, unknown>> => ({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...keys] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });
    const add = (
      fn: AppFunction,
      sid: string,
      actions: readonly string[],
      resources: string[],
      conditions?: Record<string, Record<string, unknown>>,
    ): void => {
      fn.fn.addToRolePolicy(
        new PolicyStatement({
          sid,
          effect: Effect.ALLOW,
          actions: [...actions],
          resources,
          ...(conditions && { conditions }),
        }),
      );
    };

    // --- trip-reevaluation-failed (no consumer, no alarm: CD-3 OFF) --------------------------------
    this.failedQueue = new Queue(this, 'TripReevaluationFailedQueue', {
      queueName: resourceName(config, TRAVEL_NAMES.failedQueue),
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // --- api-travel -------------------------------------------------------------------------------
    this.function = new AppFunction(this, 'Function', {
      config,
      name: TRAVEL_FUNCTION_NAME,
      metricsContext: 'Travel',
      entry: 'services/api/src/travel/handler.ts',
      memorySize: API_TRAVEL_MEMORY_MB,
      timeout: Duration.seconds(API_TRAVEL_TIMEOUT_SECONDS),
      description: 'Travel readiness: coverage, checks, travel plans, results, reminders (010).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        RULES_PACK_ID: config.rules.packId,
      },
    });
    add(
      this.function,
      TRAVEL_API_SIDS.main,
      TRAVEL_API_MAIN_ACTIONS,
      [tableArn, ...TRAVEL_API_INDEXES.map(indexArn)],
      leading(TRAVEL_API_LEADING_KEYS),
    );
    add(
      this.function,
      TRAVEL_API_SIDS.metrics,
      ['dynamodb:UpdateItem'],
      [tableArn],
      leading(TRAVEL_METRICS_LEADING_KEYS),
    );
    add(
      this.function,
      TRAVEL_API_SIDS.rules,
      TRAVEL_RULES_READ_ACTIONS,
      [tableArn],
      leading(TRAVEL_RULES_LEADING_KEYS),
    );
    add(
      this.function,
      TRAVEL_API_SIDS.ssm,
      ['ssm:GetParameter'],
      [
        // cursor-hmac-key: list cursors. email-hmac-key: root of the rate-limit subject hash.
        ssmArn(ssmPath(config, 'api', 'cursor-hmac-key')),
        ssmArn(ssmPath(config, 'api', 'email-hmac-key')),
      ],
    );
    const integration = new HttpLambdaIntegration('TravelIntegration', this.function.fn);
    this.routes = TRAVEL_ROUTES.map(({ method, path }) =>
      props.routes.addRoute({ method, path, integration }),
    );

    // --- trip-reevaluator -----------------------------------------------------------------------------
    const reevaluatorName = resourceName(config, REEVALUATOR_FUNCTION_NAME);
    this.reevaluator = new AppFunction(this, 'Reevaluator', {
      config,
      name: REEVALUATOR_FUNCTION_NAME,
      metricsContext: 'Travel',
      entry: 'services/api/src/travel/reevaluator.ts',
      memorySize: REEVALUATOR_MEMORY_MB,
      timeout: Duration.seconds(REEVALUATOR_TIMEOUT_SECONDS),
      description:
        'Re-evaluates travel plans on pet data changes and rules publications (stream + fan-out) (010).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        TRIP_REEVALUATOR_FUNCTION_NAME: reevaluatorName,
        FANOUT_CHUNK: String(config.travel.fanout.chunkTrips),
        FANOUT_BUDGET_SECONDS: String(config.travel.fanout.budgetSeconds),
        RULES_PACK_ID: config.rules.packId,
      },
    });
    const reevaluator = this.reevaluator;
    add(
      reevaluator,
      REEVALUATOR_SIDS.main,
      REEVALUATOR_MAIN_ACTIONS,
      [tableArn, ...REEVALUATOR_INDEXES.map(indexArn)],
      leading(REEVALUATOR_LEADING_KEYS),
    );
    add(
      reevaluator,
      REEVALUATOR_SIDS.rules,
      TRAVEL_RULES_READ_ACTIONS,
      [tableArn],
      leading(TRAVEL_RULES_LEADING_KEYS),
    );
    add(reevaluator, REEVALUATOR_SIDS.gsi2, REEVALUATOR_GSI2_ACTIONS, [indexArn(MAIN_INDEX.GSI2)]);
    // Continuation: asynchronous invoke of itself, by literal ARN built from the name (a token would be a role <->
    // function cycle: the 007 import-worker pattern).
    add(
      reevaluator,
      REEVALUATOR_SIDS.selfInvoke,
      ['lambda:InvokeFunction'],
      [
        stack.formatArn({
          service: 'lambda',
          resource: 'function',
          resourceName: reevaluatorName,
          arnFormat: ArnFormat.COLON_RESOURCE_NAME,
        }),
      ],
    );
    // Fan-out continuation: Lambda retries a throttled async invoke itself up to maxEventAge. No reserved concurrency.
    reevaluator.fn.configureAsyncInvoke({
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(this.failedQueue),
    });

    // --- CD-1 stream mapping (flag) --------------------------------------------------------------------
    const { reevaluator: flags } = config.travel;
    if (flags.enabled) {
      const tableStreamArn = mainTable.tableStreamArn;
      if (tableStreamArn === undefined)
        throw new Error('The main table has no stream (data-model §1.1).');
      // Same table seen through its attributes, so `tableStreamArn` is a plain string for the event source.
      const streamSource = Table.fromTableAttributes(this, 'MainTableStream', {
        tableArn,
        tableStreamArn,
      });
      reevaluator.fn.addEventSource(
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
          filters: reevaluatorFilters(),
        }),
      );
      // Lambda checks the function role at CreateEventSourceMapping (stream read, destination): order the mapping after
      // the role's default policy explicitly (iam-precheck section 2), not only through the function.
      const policy = reevaluator.fn.role?.node.tryFindChild('DefaultPolicy');
      if (policy === undefined) throw new Error('trip-reevaluator has no default policy.');
      const mappings = reevaluator.fn.node
        .findAll()
        .filter((c): c is CfnEventSourceMapping => c instanceof CfnEventSourceMapping);
      for (const mapping of mappings) mapping.node.addDependency(policy);
    }
  }
}
