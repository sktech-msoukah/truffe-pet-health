// Pets construct of the Workflows stack (003 T030, plan D5/D9, "AWS Architecture Impact"):
// [US-020] [US-022] [FR-055] [FR-056] [NFR-012] [NFR-013] [NFR-029] [NFR-031]
//
// - `doc-processor` (reserved role `truffe-pet-health-<env>-doc-processor-role`, 1,536 MB / 60 s, 1,024 MB
//   ephemeral, sharp linux-arm64 bundled without Docker): reacts to `ScanCompleted` of photo staging keys
//   (EventBridge rule `scan-completed-photos`, env-scoped, retry 2 / 1 h, DLQ `pets-failed`) and to the
//   synchronous crop invoke of api-pets. Async-invoke config: 2 retries, on-failure -> `pets-failed`.
// - `pets-failed`: SQS (SSE-SQS, 14 days), NO consumer (no polling cost, ADR-0003 amendment).
// - `pet-purge-worker` (512 MB / 60 s) and the `pet-purge` Standard state machine: units in order, each looping
//   on a cursor through a `Choice` (at most 200 iterations), retry on throttling and task failure, `Catch` ->
//   `Fail` (the FAILED status event reaches `pets-failed` through a rule, one message), 1 h timeout, log level ERROR without execution data,
//   X-Ray. Execution name = petId (exactly-once start, `<petId>-r<n>` for a restart).
// - account-jobs (002) gets `states:StartExecution` / `DescribeExecution` on `pet-purge` and its ARN.
// Permissions only through explicit statements on literal ARNs; the env boundary caps them (no change).
import { ArnFormat, Duration, Size, Stack } from 'aws-cdk-lib';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import { EventField, RuleTargetInput } from 'aws-cdk-lib/aws-events';
import { LambdaFunction, SqsQueue } from 'aws-cdk-lib/aws-events-targets';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Bucket } from 'aws-cdk-lib/aws-s3';
import {
  Chain,
  Choice,
  Condition,
  DefinitionBody,
  Fail,
  JsonPath,
  LogLevel,
  Pass,
  Result,
  StateMachine,
  StateMachineType,
  TaskInput,
} from 'aws-cdk-lib/aws-stepfunctions';
import { LambdaInvoke } from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { ResolvedConfig } from '../../config/index.ts';
import { bucketName, logGroupName, resourceName } from '../naming.ts';
import { AppFunction } from './app-function.ts';
import { BUCKET_NAMES, DOCUMENT_PREFIXES } from './buckets.ts';
import { EnvScopedRule } from './env-scoped-rule.ts';

/** Short names (`truffe-pet-health-<env>-<name>`). */
export const PETS_NAMES = {
  docProcessor: 'doc-processor',
  docProcessorRole: 'doc-processor-role',
  purgeWorker: 'pet-purge-worker',
  stateMachine: 'pet-purge',
  failedQueue: 'pets-failed',
  photoRule: 'scan-completed-photos',
  documentsRule: 'scan-completed-documents',
  purgeFailureRule: 'pet-purge-failed',
} as const;

/** Terminal execution statuses that must reach `pets-failed` (the Catch covers task errors only). */
export const PET_PURGE_FAILURE_STATUSES = ['FAILED', 'TIMED_OUT', 'ABORTED'] as const;

/** Segments of the state machine log group (`/truffe-pet-health/<env>/states/pet-purge`). */
export const PET_PURGE_LOG_GROUP_SEGMENTS = ['states', 'pet-purge'] as const;

/** `detail.key` of a photo staging object (data-model 003, `uploads/<sub>/photos/<petId>/<photoId>`). */
export const PHOTO_STAGING_KEY_WILDCARD = 'uploads/*/photos/*';

/** `detail.key` of a document staging object (data-model 006, `uploads/<sub>/docs/<docId>`), disjoint from photos (D24). */
export const DOCUMENT_STAGING_KEY_WILDCARD = 'uploads/*/docs/*';

/** Units in order (services/api/src/pets/pet-purge-worker.ts `PET_PURGE_UNITS`). */
export const PET_PURGE_UNIT_NAMES = [
  'notifications',
  'documents',
  'trips',
  's3',
  'partition',
  'complete',
] as const;
/** At most this many calls of one unit (the first one included) before the execution fails. */
export const MAX_UNIT_ITERATIONS = 200;
export const PET_PURGE_EXECUTION_TIMEOUT = Duration.hours(1);
/** doc-processor sizing: PDF pages rendered by pdfjs on a native canvas, then sharp (006 R-1, plan D5). */
export const DOC_PROCESSOR_MEMORY_MB = 2048;
export const DOC_PROCESSOR_TIMEOUT_SECONDS = 120;
/** Native modules kept outside the esbuild bundle (linux-arm64 prebuilts, no Docker). */
export const DOC_PROCESSOR_NODE_MODULES = ['sharp', 'pdfjs-dist', '@napi-rs/canvas'] as const;
export const DOC_PROCESSOR_EPHEMERAL_MB = 1024;

export interface PetsProps {
  readonly config: ResolvedConfig;
  readonly mainTable: Table;
  readonly auditTable: Table;
  readonly documents: Bucket;
  readonly userContentKey: IKey;
  /** account-jobs of the Account construct (002): receives `pet-purge` access. */
  readonly accountJobs: AppFunction;
}

export class Pets extends Construct {
  public readonly docProcessor: AppFunction;
  public readonly purgeWorker: AppFunction;
  public readonly failedQueue: Queue;
  public readonly photoRule: EnvScopedRule;
  public readonly documentsRule: EnvScopedRule;
  public readonly purgeFailureRule: EnvScopedRule;
  public readonly stateMachine: StateMachine;
  public readonly stateMachineLogGroup: LogGroup;

  public constructor(scope: Construct, id: string, props: PetsProps) {
    super(scope, id);
    const { config, mainTable, auditTable, documents, userContentKey } = props;
    const stack = Stack.of(this);
    const viaS3 = {
      StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` },
    };
    const allow = (
      fn: AppFunction,
      actions: string[],
      resources: string[],
      conditions?: Record<string, Record<string, unknown>>,
    ): void =>
      fn.fn.addToRolePolicy(
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions,
          resources,
          ...(conditions && { conditions }),
        }),
      );

    // --- pets-failed (no consumer) -----------------------------------------------------------
    this.failedQueue = new Queue(this, 'PetsFailedQueue', {
      queueName: resourceName(config, PETS_NAMES.failedQueue),
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // --- doc-processor -------------------------------------------------------------------------
    this.docProcessor = new AppFunction(this, 'DocProcessor', {
      config,
      name: PETS_NAMES.docProcessor,
      roleName: PETS_NAMES.docProcessorRole,
      metricsContext: 'Pets',
      entry: 'services/api/src/doc-processor/handler.ts',
      memorySize: DOC_PROCESSOR_MEMORY_MB,
      timeout: Duration.seconds(DOC_PROCESSOR_TIMEOUT_SECONDS),
      ephemeralStorageSize: Size.mebibytes(DOC_PROCESSOR_EPHEMERAL_MB),
      description:
        'Photo pipeline and document vault pipeline after the scan: sanitise, crop, resize, render PDF pages (US-020, FR-056, 006).',
      nodeModules: DOC_PROCESSOR_NODE_MODULES,
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        DOCUMENTS_BUCKET: documents.bucketName,
      },
    });
    const docFn = this.docProcessor;
    docFn.fn.configureAsyncInvoke({
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(this.failedQueue),
    });
    // 006: the document commit is a transaction (Update DOC#/COUNTERS, ConditionCheck PET META, Put PDOC#/NOTIF#);
    // no index is read. `TransactWriteItems` has no IAM action of its own.
    allow(
      docFn,
      [
        'dynamodb:GetItem',
        'dynamodb:UpdateItem',
        'dynamodb:PutItem',
        'dynamodb:ConditionCheckItem',
      ],
      [mainTable.tableArn],
    );
    // Staging read and cleanup (the scan gate of the bucket policy still requires scan-status=clean to read).
    allow(
      docFn,
      ['s3:GetObject', 's3:GetObjectVersion', 's3:DeleteObject', 's3:DeleteObjectVersion'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/photos/*`)],
    );
    // Renditions: written clean, the only tag key allowed on the put is `scan-status`.
    allow(
      docFn,
      ['s3:PutObject', 's3:PutObjectTagging'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.photos}*`)],
      { 'ForAllValues:StringEquals': { 's3:RequestObjectTagKeys': ['scan-status'] } },
    );
    allow(
      docFn,
      ['s3:GetObject', 's3:DeleteObject'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.photos}*`)],
    );
    // 006 document staging (read, clean-up) and vault (clean writes; no GetObject on vault/).
    allow(
      docFn,
      ['s3:GetObject', 's3:GetObjectVersion', 's3:DeleteObject', 's3:DeleteObjectVersion'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/docs/*`)],
    );
    allow(
      docFn,
      ['s3:PutObject', 's3:PutObjectTagging'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`)],
      { 'ForAllValues:StringEquals': { 's3:RequestObjectTagKeys': ['scan-status'] } },
    );
    allow(docFn, ['s3:DeleteObject'], [documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`)]);
    allow(docFn, ['kms:GenerateDataKey', 'kms:Decrypt'], [userContentKey.keyArn], viaS3);

    // --- scan-completed-photos rule -> doc-processor -----------------------------------------
    this.photoRule = new EnvScopedRule(this, 'ScanCompletedPhotosRule', {
      config,
      name: PETS_NAMES.photoRule,
      description:
        `Sends ${config.envName} ScanCompleted events of pet photo staging keys to doc-processor ` +
        '(FR-056, NFR-012).',
      eventPattern: {
        source: [AV_EVENT_SOURCE],
        detailType: [SCAN_COMPLETED_DETAIL_TYPE],
        detail: {
          env: [config.envName],
          bucket: [bucketName(config, BUCKET_NAMES.documents)],
          key: [{ wildcard: PHOTO_STAGING_KEY_WILDCARD }],
        },
      },
      targets: [
        new LambdaFunction(docFn.fn, {
          retryAttempts: 2,
          maxEventAge: Duration.hours(1),
          deadLetterQueue: this.failedQueue,
        }),
      ],
    });

    // --- scan-completed-documents rule -> doc-processor (D24: disjoint from the photo rule) -----
    this.documentsRule = new EnvScopedRule(this, 'ScanCompletedDocumentsRule', {
      config,
      name: PETS_NAMES.documentsRule,
      description:
        `Sends ${config.envName} ScanCompleted events of document staging keys to doc-processor ` +
        '(FR-116, NFR-012).',
      eventPattern: {
        source: [AV_EVENT_SOURCE],
        detailType: [SCAN_COMPLETED_DETAIL_TYPE],
        detail: {
          env: [config.envName],
          bucket: [bucketName(config, BUCKET_NAMES.documents)],
          key: [{ wildcard: DOCUMENT_STAGING_KEY_WILDCARD }],
        },
      },
      targets: [
        new LambdaFunction(docFn.fn, {
          retryAttempts: 2,
          maxEventAge: Duration.hours(1),
          deadLetterQueue: this.failedQueue,
        }),
      ],
    });

    // --- pet-purge-worker ---------------------------------------------------------------------
    this.purgeWorker = new AppFunction(this, 'PurgeWorker', {
      config,
      name: PETS_NAMES.purgeWorker,
      metricsContext: 'Pets',
      entry: 'services/api/src/pets/pet-purge-worker.ts',
      memorySize: 512,
      timeout: Duration.seconds(60),
      description: 'Purges one unit of a pet deletion (US-022, FR-055).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        DOCUMENTS_BUCKET: documents.bucketName,
      },
    });
    const purgeFn = this.purgeWorker;
    // Partition queries and deletes on the table itself (no index is read); META + COUNTERS transaction.
    allow(
      purgeFn,
      [
        'dynamodb:Query',
        'dynamodb:GetItem',
        'dynamodb:UpdateItem',
        'dynamodb:DeleteItem',
        'dynamodb:BatchWriteItem',
      ],
      [mainTable.tableArn],
    );
    // Audit table: append only, the table ARN itself (no index).
    allow(purgeFn, ['dynamodb:PutItem'], [auditTable.tableArn]);
    allow(purgeFn, ['s3:ListBucket', 's3:ListBucketVersions'], [documents.bucketArn], {
      StringLike: {
        's3:prefix': [`${DOCUMENT_PREFIXES.photos}*`, `${DOCUMENT_PREFIXES.uploads}*`],
      },
    });
    allow(
      purgeFn,
      ['s3:DeleteObject', 's3:DeleteObjectVersion'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.photos}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/photos/*`),
      ],
    );
    // 006 documents unit (L-1): vault files and unprocessed staging uploads have deterministic keys (no
    // listing). DeleteObject only (no DeleteObjectVersion): noncurrent versions are left to the 30-day
    // lifecycle expiry (F-4), so a compromised purge worker cannot permanently erase vault history.
    allow(
      purgeFn,
      ['s3:DeleteObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/docs/*`),
      ],
    );

    // --- pet-purge state machine ----------------------------------------------------------------
    this.stateMachineLogGroup = new LogGroup(this, 'PurgeLogGroup', {
      logGroupName: logGroupName(config, ...PET_PURGE_LOG_GROUP_SEGMENTS),
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: config.removalPolicy,
    });

    // Failure path shared by every Catch and by the iteration cap: Fail only. The FAILED status change is
    // what reaches pets-failed (rule below, ids only), so one failure = exactly one message (CR2-03).
    const failed = new Fail(this, 'PetPurgeFailed', {
      stateName: 'Pet purge failed',
      error: 'PetPurgeFailed',
      cause: 'A pet-purge unit failed or exceeded its iteration cap; see pets-failed.',
    });

    /** One unit: an iteration counter, a first call, then a cursor loop through a Choice (cap 200). */
    const unitChain = (unit: (typeof PET_PURGE_UNIT_NAMES)[number]): Chain => {
      const base = {
        sub: JsonPath.stringAt('$.sub'),
        petId: JsonPath.stringAt('$.petId'),
        unit,
      };
      const call = (stateId: string, stateName: string, payload: Record<string, unknown>) => {
        const task = new LambdaInvoke(this, stateId, {
          stateName,
          lambdaFunction: purgeFn.fn,
          payload: TaskInput.fromObject(payload),
          payloadResponseOnly: true,
          resultPath: '$.step',
        });
        task.addRetry({
          errors: ['Lambda.TooManyRequestsException', 'States.TaskFailed'],
          interval: Duration.seconds(2),
          maxAttempts: 3,
          backoffRate: 2,
        });
        task.addCatch(failed, { resultPath: '$.error' });
        return task;
      };
      const label = unit.charAt(0).toUpperCase() + unit.slice(1);
      const init = new Pass(this, `${label}Init`, {
        stateName: `${unit} start`,
        // The first call is already counted: at most MAX_UNIT_ITERATIONS calls in total (CR-08).
        result: Result.fromObject({ count: 1 }),
        resultPath: '$.iter',
      });
      const first = call(`${label}First`, unit, base);
      const next = call(`${label}Next`, `${unit} (continue)`, {
        ...base,
        cursor: JsonPath.stringAt('$.step.cursor'),
      });
      const count = new Pass(this, `${label}Count`, {
        stateName: `${unit} count`,
        parameters: { 'count.$': 'States.MathAdd($.iter.count, 1)' },
        resultPath: '$.iter',
      });
      const check = new Choice(this, `${label}Check`, { stateName: `${unit} finished?` });
      const done = new Pass(this, `${label}Done`, { stateName: `${unit} done` });
      init.next(first);
      first.next(check);
      check
        .when(Condition.booleanEquals('$.step.done', true), done)
        .when(Condition.numberGreaterThanEquals('$.iter.count', MAX_UNIT_ITERATIONS), failed)
        .otherwise(count);
      count.next(next);
      next.next(check);
      return Chain.custom(init, [done], done);
    };

    let definition: Chain | undefined;
    for (const unit of PET_PURGE_UNIT_NAMES) {
      const chain = unitChain(unit);
      definition = definition === undefined ? chain : definition.next(chain);
    }
    if (definition === undefined) throw new Error('pet-purge has no unit');

    this.stateMachine = new StateMachine(this, 'PurgeStateMachine', {
      stateMachineName: resourceName(config, PETS_NAMES.stateMachine),
      stateMachineType: StateMachineType.STANDARD,
      definitionBody: DefinitionBody.fromChainable(definition),
      timeout: PET_PURGE_EXECUTION_TIMEOUT,
      tracingEnabled: true,
      logs: {
        destination: this.stateMachineLogGroup,
        level: LogLevel.ERROR,
        includeExecutionData: false,
      },
    });

    // CR-08: a Catch cannot see the 1 h timeout (or an abort / runtime failure): an EventBridge rule on the
    // execution status reaches pets-failed too (ids only; no paid alarm, rule + SQS target are free).
    const stateMachineArn = `arn:aws:states:${config.region}:${config.account}:stateMachine:${resourceName(config, PETS_NAMES.stateMachine)}`;
    this.purgeFailureRule = new EnvScopedRule(this, 'PurgeExecutionFailedRule', {
      config,
      name: PETS_NAMES.purgeFailureRule,
      description: `Sends ${config.envName} pet-purge executions that failed, timed out or were aborted to pets-failed (FR-055).`,
      eventPattern: {
        source: ['aws.states'],
        detailType: ['Step Functions Execution Status Change'],
        detail: {
          status: [...PET_PURGE_FAILURE_STATUSES],
          stateMachineArn: [stateMachineArn],
        },
      },
      envField: { path: ['detail', 'stateMachineArn'], value: stateMachineArn },
      targets: [
        new SqsQueue(this.failedQueue, {
          message: RuleTargetInput.fromObject({
            kind: 'pet-purge',
            status: EventField.fromPath('$.detail.status'),
            executionArn: EventField.fromPath('$.detail.executionArn'),
          }),
        }),
      ],
    });

    // --- account-jobs reconciler (restarts stale PETPURGE pets, plan D9) -------------------------
    const jobs = props.accountJobs;
    jobs.fn.addEnvironment('PET_PURGE_STATE_MACHINE_ARN', this.stateMachine.stateMachineArn);
    this.stateMachine.grantStartExecution(jobs.fn);
    allow(
      jobs,
      ['states:DescribeExecution'],
      [
        stack.formatArn({
          service: 'states',
          resource: 'execution',
          arnFormat: ArnFormat.COLON_RESOURCE_NAME,
          resourceName: `${resourceName(config, PETS_NAMES.stateMachine)}:*`,
        }),
      ],
    );
  }
}
