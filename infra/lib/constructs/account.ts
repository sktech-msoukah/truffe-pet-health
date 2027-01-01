// Account construct of the Workflows stack (002 T041, plan "AWS Architecture Impact"): export and
// purge of personal data, daily account jobs. [US-010] [US-011] [US-013] [FR-021] [FR-024] [FR-029]
// [FR-215] [NFR-013] [NFR-029] [NFR-031]
//
// - `export-worker` (1,024 MB / 10 min): async invoke from api-account (retry 2, max event age 6 h),
//   on-failure destination = SQS `export-failed` (SSE-SQS, 14 days, NO consumer: no polling cost,
//   ADR-0003 amendment).
// - `purge-worker` (512 MB / 60 s): called by the `account-purge` state machine; the ONLY function of
//   this stack with `cognito-idp:AdminDeleteUser`.
// - `account-jobs` (512 MB / 10 min): daily EventBridge Scheduler at 03:00 Europe/Paris.
// - `account-purge`: Step Functions Standard, `identity` first (data-model review F-04), then the data
//   units (max concurrency 2), `user-partition`, `complete`; each task loops on a cursor via a Choice.
// Permissions only through grants or explicit statements on literal ARNs; the env boundary caps them
// (iam/cdk/app-permissions-boundary-*.json: no change needed; `dynamodb:Scan` is denied there).
import { ArnFormat, Duration, Stack, TimeZone } from 'aws-cdk-lib';
import type { Table } from 'aws-cdk-lib/aws-dynamodb';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import type { UserPool } from 'aws-cdk-lib/aws-cognito';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import type { Bucket } from 'aws-cdk-lib/aws-s3';
import { Schedule, ScheduleExpression, ScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke as ScheduleLambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import {
  Chain,
  Choice,
  Condition,
  DefinitionBody,
  JsonPath,
  LogLevel,
  Map as SfnMap,
  Pass,
  Result,
  StateMachine,
  StateMachineType,
  TaskInput,
} from 'aws-cdk-lib/aws-stepfunctions';
import { LambdaInvoke } from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { JOBS_SCHEDULE_GROUP_NAME } from '../stacks/foundation-stack.ts';
import { logGroupName, resourceName, ssmPath } from '../naming.ts';
import { AppFunction } from './app-function.ts';
import { DOCUMENT_PREFIXES, EXPORT_PREFIXES } from './buckets.ts';

/** Short names (`truffe-pet-health-<env>-<name>`). */
export const ACCOUNT_NAMES = {
  exportWorker: 'export-worker',
  purgeWorker: 'purge-worker',
  jobs: 'account-jobs',
  stateMachine: 'account-purge',
  exportFailedQueue: 'export-failed',
  schedule: 'account-jobs-daily',
} as const;

/** Segments of the state machine log group (`/truffe-pet-health/<env>/states/account-purge`). */
export const PURGE_LOG_GROUP_SEGMENTS = ['states', 'account-purge'] as const;

/** Daily job: `cron(0 3 * * ? *)` in the `Europe/Paris` zone (FR-215). */
export const JOBS_CRON = { minute: '0', hour: '3' } as const;
export const JOBS_TIME_ZONE = 'Europe/Paris';

/** Purge units in order: `identity` first (F-04), then the data units, then the user partition. */
export const DATA_PURGE_UNITS = ['pets', 'imports', 'grants', 'lookups', 's3'] as const;
export const PURGE_EXECUTION_TIMEOUT = Duration.hours(1);
export const DATA_UNITS_MAX_CONCURRENCY = 2;

const MAIN_TABLE_ACTIONS = {
  exportWorker: ['dynamodb:GetItem', 'dynamodb:UpdateItem', 'dynamodb:PutItem', 'dynamodb:Query'],
  purgeWorker: [
    'dynamodb:Query',
    'dynamodb:GetItem',
    'dynamodb:UpdateItem',
    'dynamodb:DeleteItem',
    'dynamodb:BatchWriteItem',
  ],
  jobs: [
    'dynamodb:Query',
    'dynamodb:GetItem',
    'dynamodb:UpdateItem',
    'dynamodb:PutItem',
    'dynamodb:DeleteItem',
    // TransactWriteItems is authorised through the per-item actions (PutItem/UpdateItem/DeleteItem).
  ],
} as const;

const LOG_RETENTION = RetentionDays.ONE_MONTH;

export interface AccountProps {
  readonly config: ResolvedConfig;
  readonly mainTable: Table;
  readonly auditTable: Table;
  readonly documents: Bucket;
  readonly exports: Bucket;
  readonly userContentKey: IKey;
  readonly userPool: UserPool;
  /** SES identity ARN (undefined: no identity in this mode, no `ses:SendEmail` grant). */
  readonly sesIdentityArn: string | undefined;
  readonly configurationSetName: string;
  /** `https://<webHost>` or the CloudFront origin (links in emails). */
  readonly appBaseUrl: string;
}

/** `kms:ViaService` condition limiting key use to S3 in the env's region. */
function viaS3(config: ResolvedConfig): Record<string, Record<string, unknown>> {
  return { StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` } };
}

export class Account extends Construct {
  public readonly exportWorker: AppFunction;
  public readonly purgeWorker: AppFunction;
  public readonly jobs: AppFunction;
  public readonly exportFailedQueue: Queue;
  public readonly stateMachine: StateMachine;
  public readonly stateMachineLogGroup: LogGroup;
  public readonly schedule: Schedule;

  public constructor(scope: Construct, id: string, props: AccountProps) {
    super(scope, id);
    const { config, mainTable, auditTable, documents, exports, userContentKey, userPool } = props;
    const stack = Stack.of(this);
    const ssmArn = (name: string): string =>
      stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) });

    const fromEmailParam = ssmPath(config, 'messaging', 'from-email');
    const configSetParam = ssmPath(config, 'messaging', 'configuration-set-name');
    const hmacKeyArn = ssmArn(ssmPath(config, 'api', 'email-hmac-key'));
    const allowList = (config.emailAllowList ?? []).join(',');

    // Bucket env names: the unified convention of 000/001/T040 (malware-scan, av-scanner).
    const bucketEnv = {
      DOCUMENTS_BUCKET: documents.bucketName,
      EXPORTS_BUCKET: exports.bucketName,
    };
    const tableEnv = {
      MAIN_TABLE_NAME: mainTable.tableName,
      AUDIT_TABLE_NAME: auditTable.tableName,
    };
    const mailEnv = {
      MESSAGING_FROM_EMAIL_PARAM: fromEmailParam,
      MESSAGING_CONFIGURATION_SET_PARAM: configSetParam,
      ...(allowList !== '' && { EMAIL_ALLOW_LIST: allowList }),
    };

    const addStatement = (fn: AppFunction, statement: PolicyStatement): void => {
      fn.fn.addToRolePolicy(statement);
    };
    const allow = (
      fn: AppFunction,
      actions: string[],
      resources: string[],
      conditions?: Record<string, Record<string, unknown>>,
    ): void =>
      addStatement(
        fn,
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions,
          resources,
          ...(conditions && { conditions }),
        }),
      );
    const sendMail = (fn: AppFunction): void => {
      allow(fn, ['ssm:GetParameters'], [ssmArn(fromEmailParam), ssmArn(configSetParam)]);
      if (props.sesIdentityArn !== undefined) {
        allow(
          fn,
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
    };

    // --- export-failed queue (no consumer) ----------------------------------------------------
    this.exportFailedQueue = new Queue(this, 'ExportFailedQueue', {
      queueName: resourceName(config, ACCOUNT_NAMES.exportFailedQueue),
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // --- export-worker --------------------------------------------------------------------------
    this.exportWorker = new AppFunction(this, 'ExportWorker', {
      config,
      name: ACCOUNT_NAMES.exportWorker,
      metricsContext: 'Account',
      entry: 'services/api/src/account/export-worker.ts',
      memorySize: 1024,
      timeout: Duration.minutes(10),
      description: 'Builds the personal data export archive (US-010, FR-021).',
      environment: {
        ...tableEnv,
        ...bucketEnv,
        ...mailEnv,
        USER_POOL_ID: userPool.userPoolId,
        APP_BASE_URL: props.appBaseUrl,
      },
    });
    const exportFn = this.exportWorker;
    exportFn.fn.configureAsyncInvoke({
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(this.exportFailedQueue),
    });
    mainTable.grant(exportFn.fn, ...MAIN_TABLE_ACTIONS.exportWorker);
    auditTable.grant(exportFn.fn, 'dynamodb:PutItem');
    allow(
      exportFn,
      ['s3:GetObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.photos}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*/original`),
      ],
    );
    allow(
      exportFn,
      ['s3:PutObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
      [exports.arnForObjects(`${EXPORT_PREFIXES.exports}*`)],
    );
    allow(exportFn, ['kms:Decrypt', 'kms:GenerateDataKey'], [userContentKey.keyArn], viaS3(config));
    allow(exportFn, ['cognito-idp:AdminGetUser'], [userPool.userPoolArn]);
    sendMail(exportFn);

    // --- purge-worker ---------------------------------------------------------------------------
    this.purgeWorker = new AppFunction(this, 'PurgeWorker', {
      config,
      name: ACCOUNT_NAMES.purgeWorker,
      metricsContext: 'Account',
      entry: 'services/api/src/account/purge-worker.ts',
      memorySize: 512,
      timeout: Duration.seconds(60),
      description: 'Purges one unit of an account deletion (US-011, FR-024).',
      environment: { ...tableEnv, ...bucketEnv, USER_POOL_ID: userPool.userPoolId },
    });
    const purgeFn = this.purgeWorker;
    mainTable.grant(purgeFn.fn, ...MAIN_TABLE_ACTIONS.purgeWorker);
    auditTable.grant(purgeFn.fn, 'dynamodb:PutItem');
    allow(
      purgeFn,
      ['cognito-idp:AdminUserGlobalSignOut', 'cognito-idp:AdminDeleteUser'],
      [userPool.userPoolArn],
    );
    allow(purgeFn, ['ssm:GetParameter'], [hmacKeyArn]);
    const purgePrefixes: readonly (readonly [Bucket, readonly string[]])[] = [
      [
        documents,
        [
          DOCUMENT_PREFIXES.vault,
          DOCUMENT_PREFIXES.uploads,
          DOCUMENT_PREFIXES.photos,
          // 007 import outputs `imports/<sub>/` (CL-33); staging `uploads/<sub>/imports/` is under uploads/.
          DOCUMENT_PREFIXES.imports,
        ],
      ],
      [exports, [EXPORT_PREFIXES.exports, EXPORT_PREFIXES.summaries]],
    ];
    for (const [bucket, prefixes] of purgePrefixes) {
      allow(purgeFn, ['s3:ListBucketVersions'], [bucket.bucketArn], {
        StringLike: { 's3:prefix': prefixes.map((p) => `${p}*`) },
      });
      allow(
        purgeFn,
        ['s3:DeleteObject', 's3:DeleteObjectVersion'],
        prefixes.map((p) => bucket.arnForObjects(`${p}*`)),
      );
    }

    // --- account-purge state machine ----------------------------------------------------------
    this.stateMachineLogGroup = new LogGroup(this, 'PurgeLogGroup', {
      logGroupName: logGroupName(config, ...PURGE_LOG_GROUP_SEGMENTS),
      retention: LOG_RETENTION,
      removalPolicy: config.removalPolicy,
    });

    /**
     * One purge unit: call without cursor, then loop on `done` (a Choice) passing the cursor back.
     * `unit` is a literal or a JSON path (Map item).
     */
    const unitChain = (name: string, unit: string): Chain => {
      const base = {
        deletionId: JsonPath.stringAt('$.deletionId'),
        sub: JsonPath.stringAt('$.sub'),
        unit,
      };
      const task = (id: string, stateName: string, payload: Record<string, unknown>) => {
        const t = new LambdaInvoke(this, id, {
          stateName,
          lambdaFunction: purgeFn.fn,
          payload: TaskInput.fromObject(payload),
          payloadResponseOnly: true,
          resultPath: '$.step',
        });
        t.addRetry({
          errors: ['Lambda.TooManyRequestsException', 'States.TaskFailed'],
          interval: Duration.seconds(2),
          maxAttempts: 3,
          backoffRate: 2,
        });
        return t;
      };
      const first = task(`${name}Start`, name, base);
      const next = task(`${name}Continue`, `${name} (continue)`, {
        ...base,
        cursor: JsonPath.stringAt('$.step.cursor'),
      });
      const check = new Choice(this, `${name}Check`, { stateName: `${name} finished?` });
      const done = new Pass(this, `${name}Done`, { stateName: `${name} done` });
      first.next(check);
      check.when(Condition.booleanEquals('$.step.done', true), done).otherwise(next);
      next.next(check);
      return Chain.custom(first, [done], done);
    };

    const dataUnits = new SfnMap(this, 'DataUnitsMap', {
      stateName: 'Data units',
      itemsPath: '$.units',
      itemSelector: {
        deletionId: JsonPath.stringAt('$.deletionId'),
        sub: JsonPath.stringAt('$.sub'),
        unit: JsonPath.stringAt('$$.Map.Item.Value'),
      },
      maxConcurrency: DATA_UNITS_MAX_CONCURRENCY,
      resultPath: JsonPath.DISCARD,
    });
    dataUnits.itemProcessor(unitChain('Unit', JsonPath.stringAt('$.unit')));

    const definition = unitChain('Identity', 'identity')
      .next(
        new Pass(this, 'ListDataUnits', {
          stateName: 'List data units',
          result: Result.fromArray([...DATA_PURGE_UNITS]),
          resultPath: '$.units',
        }),
      )
      .next(dataUnits)
      .next(unitChain('UserPartition', 'user-partition'))
      .next(unitChain('Complete', 'complete'));

    this.stateMachine = new StateMachine(this, 'PurgeStateMachine', {
      stateMachineName: resourceName(config, ACCOUNT_NAMES.stateMachine),
      stateMachineType: StateMachineType.STANDARD,
      definitionBody: DefinitionBody.fromChainable(definition),
      timeout: PURGE_EXECUTION_TIMEOUT,
      tracingEnabled: true,
      logs: {
        destination: this.stateMachineLogGroup,
        level: LogLevel.ERROR,
        includeExecutionData: false,
      },
    });

    // --- account-jobs + daily schedule ----------------------------------------------------------
    this.jobs = new AppFunction(this, 'Jobs', {
      config,
      name: ACCOUNT_NAMES.jobs,
      metricsContext: 'Account',
      entry: 'services/api/src/account/jobs.ts',
      memorySize: 512,
      timeout: Duration.minutes(15),
      description: 'Daily account jobs: inactivity purge, reconcile, legal campaign (FR-215).',
      environment: {
        ...tableEnv,
        ...bucketEnv,
        ...mailEnv,
        USER_POOL_ID: userPool.userPoolId,
        APP_BASE_URL: props.appBaseUrl,
        ACCOUNT_PURGE_STATE_MACHINE_ARN: this.stateMachine.stateMachineArn,
        // Dev only (schema refuses `true` for prod): absent otherwise, never set to "false".
        ...(config.allowClockOverride && { ALLOW_CLOCK_OVERRIDE: 'true' }),
      },
    });
    const jobsFn = this.jobs;
    mainTable.grant(jobsFn.fn, ...MAIN_TABLE_ACTIONS.jobs);
    auditTable.grant(jobsFn.fn, 'dynamodb:PutItem');
    allow(
      jobsFn,
      ['cognito-idp:AdminGetUser', 'cognito-idp:AdminUserGlobalSignOut'],
      [userPool.userPoolArn],
    );
    allow(jobsFn, ['ssm:GetParameter'], [hmacKeyArn]);
    // 011 (F-2, CL-29): the DOCDELETE reconciler removes the objects of a deleted document (`DeleteObjects` is authorised
    // per key as `s3:DeleteObject`). The same 2 prefixes as `api-documents`; no version id, no list, no KMS (delete only).
    allow(
      jobsFn,
      ['s3:DeleteObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/docs/*`),
      ],
    );
    this.stateMachine.grantStartExecution(jobsFn.fn);
    allow(
      jobsFn,
      ['states:DescribeExecution'],
      [
        stack.formatArn({
          service: 'states',
          resource: 'execution',
          arnFormat: ArnFormat.COLON_RESOURCE_NAME,
          resourceName: `${resourceName(config, ACCOUNT_NAMES.stateMachine)}:*`,
        }),
      ],
    );
    sendMail(jobsFn);

    this.schedule = new Schedule(this, 'JobsSchedule', {
      scheduleName: resourceName(config, ACCOUNT_NAMES.schedule),
      description: 'Daily account jobs at 03:00 Europe/Paris (FR-215).',
      // Literal name of the Foundation group: no cross-stack token.
      scheduleGroup: ScheduleGroup.fromScheduleGroupName(
        this,
        'JobsScheduleGroup',
        resourceName(config, JOBS_SCHEDULE_GROUP_NAME),
      ),
      schedule: ScheduleExpression.cron({ ...JOBS_CRON, timeZone: TimeZone.EUROPE_PARIS }),
      target: new ScheduleLambdaInvoke(jobsFn.fn, { retryAttempts: 2 }),
    });
  }
}
