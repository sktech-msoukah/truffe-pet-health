// 007 AI import and review: infrastructure of the import pipeline (T027, ADR-0019).
// [NFR-003] [NFR-011] [NFR-012] [NFR-013] [NFR-017] [NFR-031] [NFR-035] [FR-123] [FR-126] [FR-133]
//
// - `ApiImports` (Api stack): `api-imports` (1,024 MB / 15 s) and its 15 routes, all on the JWT authorizer;
//   `POST /v1/imports` gets the stage route throttle rate 2 / burst 5 (set by the Api stack from the constants below).
// - `Imports` (Workflows stack): `import-worker` (512 MB / 900 s, async retry 2, max event age 6 h, on-failure
//   `imports-failed`), the `imports-failed` queue (SSE-SQS, 14 days, no consumer), the env-scoped rule
//   `scan-completed-imports` (target `doc-processor`, retry 2 / 1 h, DLQ `imports-failed`), the dev-only SSM
//   parameter `imports/extractor-mode`, and the 007 grants of `doc-processor`.
// - The only Bedrock caller is `import-worker`: two `bedrock:InvokeModel` statements generated from
//   `config.ai.allowedModels` exactly as T006 (`iam-precheck.md` section 2). The same list feeds `AI_ALLOWED_MODELS`.
// - Only `doc-processor` may `PutObject` on `imports/*` (R-06). `api-imports` only signs presigned POSTs on
//   `uploads/*/imports/*`.
// - No alarm, no custom metric, no state machine, no event source mapping, no schedule, no reserved or provisioned
//   concurrency (owner cost rules, 2026-12-26). SES, Cognito `AdminGetUser` and the messaging parameters are granted
//   to `import-worker` only when a sender exists (`sesIdentityArn` defined), like 001/004 (OQ-1).
// Permissions only through explicit statements on literal ARNs; the env permissions boundary caps them (no change).
import { createHash } from 'node:crypto';
import { ArnFormat, Duration, Stack } from 'aws-cdk-lib';
import { AI_CONFIG_DEFAULT_FILE_LIMITS } from '@truffe-pet-health/shared/ai/config';
import { MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import { HttpMethod, type HttpRoute } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { LambdaFunction } from 'aws-cdk-lib/aws-events-targets';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import type { Bucket } from 'aws-cdk-lib/aws-s3';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import { Queue, QueueEncryption } from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import {
  AV_EVENT_SOURCE,
  SCAN_COMPLETED_DETAIL_TYPE,
} from '@truffe-pet-health/shared/events/scan-completed';
import type { AiConfig, ResolvedConfig } from '../../config/index.ts';
import { bucketName, resourceName, ssmPath } from '../naming.ts';
import type { ApiRoutes } from './api-routes.ts';
import { AppFunction } from './app-function.ts';
import { BUCKET_NAMES, DOCUMENT_PREFIXES } from './buckets.ts';
import { EnvScopedRule } from './env-scoped-rule.ts';

/** Short names (`truffe-pet-health-<env>-<name>`). */
export const IMPORTS_NAMES = {
  api: 'api-imports',
  worker: 'import-worker',
  failedQueue: 'imports-failed',
  rule: 'scan-completed-imports',
  docProcessor: 'doc-processor',
} as const;

/** `detail.key` of an import staging object (`uploads/<sub>/imports/<importId>/<fileId>`), disjoint from photos and docs. */
export const IMPORT_STAGING_KEY_WILDCARD = 'uploads/*/imports/*';

/** Sizing (plan "Lambda functions"). The worker memory comes from `config.imports.workerMemoryMb`. */
export const API_IMPORTS_MEMORY_MB = 1024;
export const API_IMPORTS_TIMEOUT_SECONDS = 15;
export const IMPORT_WORKER_TIMEOUT_SECONDS = 900;

/** `POST /v1/imports` throttle (rate 2 / burst 5, NFR-011); the stage default stays 10/20. */
export const IMPORT_CREATE_ROUTE_KEY = 'POST /v1/imports';
export const IMPORT_CREATE_THROTTLE = { rateLimit: 2, burstLimit: 5 } as const;

/** The 15 routes of `api-imports` (14 from 007 + `GET /v1/me/import-allowance` of 008), all on the JWT authorizer. */
export const IMPORTS_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/me/import-allowance' },
  { method: HttpMethod.GET, path: '/v1/imports' },
  { method: HttpMethod.POST, path: '/v1/imports' },
  { method: HttpMethod.GET, path: '/v1/imports/{importId}' },
  { method: HttpMethod.PATCH, path: '/v1/imports/{importId}' },
  { method: HttpMethod.DELETE, path: '/v1/imports/{importId}' },
  { method: HttpMethod.POST, path: '/v1/imports/{importId}/submit' },
  { method: HttpMethod.POST, path: '/v1/imports/{importId}/retry' },
  { method: HttpMethod.GET, path: '/v1/imports/{importId}/review' },
  { method: HttpMethod.GET, path: '/v1/imports/{importId}/files/{fileId}/pages' },
  { method: HttpMethod.PATCH, path: '/v1/imports/{importId}/proposals/{proposalId}' },
  { method: HttpMethod.POST, path: '/v1/imports/{importId}/accept-remaining' },
  { method: HttpMethod.POST, path: '/v1/imports/{importId}/confirm' },
  { method: HttpMethod.GET, path: '/v1/imports/{importId}/reminder-proposals' },
  {
    method: HttpMethod.POST,
    path: '/v1/imports/{importId}/reminder-proposals/{reminderProposalId}',
  },
];

/**
 * Main table actions of `api-imports`. Confirm runs the 003/005/006 writers in-process: `ConditionCheckItem`
 * (record and course transactions), `DeleteItem` (`editOccurrence` series split), `BatchWriteItem` (discard deletes
 * the children, create writes the file items). No Scan, no PartiQL; `TransactWriteItems` has no IAM action of its own.
 */
export const API_IMPORTS_TABLE_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  'dynamodb:Query',
  'dynamodb:ConditionCheckItem',
] as const;

/** Indexes read by `api-imports`: GSI1 (owner list, chip), LSI1 (contacts, reminders), LSI2 (record candidates). */
export const API_IMPORTS_INDEXES = [MAIN_INDEX.GSI1, MAIN_INDEX.LSI1, MAIN_INDEX.LSI2] as const;

/**
 * Main table actions of `import-worker`: reads and writes the import partition (`BatchWriteItem` also deletes the
 * stale `PROP#`), `BatchGetItem` for the duplicate-chip pet names, the notification writer (Put + Update).
 */
export const IMPORT_WORKER_TABLE_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:BatchWriteItem',
] as const;

/** Indexes read by `import-worker`: GSI1 (chip lookup), LSI1 (contacts), LSI2 (record candidates). */
export const IMPORT_WORKER_INDEXES = [MAIN_INDEX.GSI1, MAIN_INDEX.LSI1, MAIN_INDEX.LSI2] as const;

/** Cognito actions of `import-worker` once a sender exists (email of the account). */
export const IMPORT_WORKER_COGNITO_ACTIONS = ['cognito-idp:AdminGetUser'] as const;

/** Statement ids of the two Bedrock statements (T006). */
export const BEDROCK_SIDS = {
  profiles: 'BedrockAllowedProfiles',
  models: 'BedrockAllowedModelsViaProfiles',
} as const;

/** Hash of the `ai` config block, pinned on each import as `configVersion` (plan "Configuration"). */
export function aiConfigVersion(ai: AiConfig): string {
  return createHash('sha256').update(JSON.stringify(ai)).digest('hex').slice(0, 12);
}

/**
 * `AI_DEFAULTS` (008 T010): the deploy side of `CONFIG#ai`, one source for `api-imports`, `api-admin` and `import-worker`.
 * Exact shape read by `parseDeployDefaults`: no `modelSettings` here (the per-model defaults live in the code).
 */
export function aiDefaultsEnv(config: ResolvedConfig): string {
  return JSON.stringify({
    defaultModelId: config.ai.defaultModelId,
    monthlyImportQuota: config.imports.monthlyImportQuota,
    spendCapMicroUsd: config.ai.spendCapDefaultMicroUsd,
    spendCapMaxMicroUsd: config.ai.spendCapMaxMicroUsd,
    fileLimits: {
      maxFiles: AI_CONFIG_DEFAULT_FILE_LIMITS.maxFiles,
      maxPages: AI_CONFIG_DEFAULT_FILE_LIMITS.maxPages,
    },
  });
}

/** The two 008 env vars of every function that reads the runtime AI configuration (`APP_ENV` is set by `AppFunction`). */
export function aiGovernanceEnv(config: ResolvedConfig): Record<string, string> {
  return { AI_DEFAULTS: aiDefaultsEnv(config), AI_ALLOWED_MODELS: allowedModelsEnv(config.ai) };
}

/** `AI_ALLOWED_MODELS`: the JSON of `ai.allowedModels`, the same list that generates the IAM statements (R-10). */
export function allowedModelsEnv(ai: AiConfig): string {
  return JSON.stringify(ai.allowedModels);
}

/** `inference-profile` ARN of an allowed model, in the stack account and region. */
export function profileArn(stack: Stack, modelId: string): string {
  return stack.formatArn({
    service: 'bedrock',
    resource: 'inference-profile',
    resourceName: modelId,
  });
}

/**
 * The two `bedrock:InvokeModel` statements of `import-worker`, exactly as T006 (`iam-precheck.md` section 2):
 * 1. the exact `eu.` inference profiles; 2. the matching foundation models in the listed EEA regions only (`ai.eeaRegions`),
 * reachable only through those profiles (`bedrock:InferenceProfileArn`). `Converse` is authorised by
 * `bedrock:InvokeModel`. No streaming action, no management action, no `aws-marketplace:*`.
 */
export function bedrockStatements(stack: Stack, ai: AiConfig): PolicyStatement[] {
  const profiles = ai.allowedModels.map((m) => profileArn(stack, m.modelId));
  // One ARN per model and EEA region, never `eu-*` (it matches eu-west-2 and eu-central-2, outside the EEA: SEC-007-01).
  const models = ai.allowedModels.flatMap((m) =>
    ai.eeaRegions.map((region) =>
      stack.formatArn({
        service: 'bedrock',
        region,
        account: '',
        resource: 'foundation-model',
        resourceName: m.foundationModelId,
      }),
    ),
  );
  return [
    new PolicyStatement({
      sid: BEDROCK_SIDS.profiles,
      effect: Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: profiles,
    }),
    new PolicyStatement({
      sid: BEDROCK_SIDS.models,
      effect: Effect.ALLOW,
      actions: ['bedrock:InvokeModel'],
      resources: models,
      conditions: { ArnLike: { 'bedrock:InferenceProfileArn': profiles } },
    }),
  ];
}

/** Literal ARN of an explicitly named function (no token: avoids a role <-> function cycle). */
function functionArnOf(stack: Stack, config: ResolvedConfig, name: string): string {
  return stack.formatArn({
    service: 'lambda',
    resource: 'function',
    resourceName: resourceName(config, name),
    arnFormat: ArnFormat.COLON_RESOURCE_NAME,
  });
}

function ssmArnOf(stack: Stack, name: string): string {
  return stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) });
}

function allow(
  fn: AppFunction,
  actions: readonly string[],
  resources: string[],
  conditions?: Record<string, Record<string, unknown>>,
): void {
  fn.fn.addToRolePolicy(
    new PolicyStatement({
      effect: Effect.ALLOW,
      actions: [...actions],
      resources,
      ...(conditions && { conditions }),
    }),
  );
}

/** Structural subset of the main table the grants need. */
export interface TableRef {
  readonly tableName: string;
  readonly tableArn: string;
}

export interface ApiImportsProps {
  readonly config: ResolvedConfig;
  readonly routes: ApiRoutes;
  readonly mainTable: TableRef;
  readonly documents: Bucket;
  readonly userContentKey: IKey;
}

/** `api-imports` and its 15 routes (Api stack). */
export class ApiImports extends Construct {
  public readonly function: AppFunction;
  public readonly routes: readonly HttpRoute[];

  public constructor(scope: Construct, id: string, props: ApiImportsProps) {
    super(scope, id);
    const { config, mainTable, documents, userContentKey } = props;
    const stack = Stack.of(this);
    const viaS3 = { StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` } };
    const extractorParam = config.imports.extractorModeParameter;

    this.function = new AppFunction(this, 'Function', {
      config,
      name: IMPORTS_NAMES.api,
      metricsContext: 'Imports',
      entry: 'services/api/src/imports/handler.ts',
      memorySize: API_IMPORTS_MEMORY_MB,
      timeout: Duration.seconds(API_IMPORTS_TIMEOUT_SECONDS),
      description: 'Import routes: upload, submit, review, confirm, reminder proposals (007).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        DOCUMENTS_BUCKET: documents.bucketName,
        IMPORT_WORKER_FUNCTION_NAME: resourceName(config, IMPORTS_NAMES.worker),
        DOC_PROCESSOR_FUNCTION_NAME: resourceName(config, IMPORTS_NAMES.docProcessor),
        IMPORTS_MONTHLY_QUOTA: String(config.imports.monthlyImportQuota),
        AI_DEFAULT_MODEL_ID: config.ai.defaultModelId,
        AI_CONFIG_VERSION: aiConfigVersion(config.ai),
        ...aiGovernanceEnv(config),
        // Dev only: the submit route pins the processor from this parameter; prod forces amazon-bedrock.
        ...(extractorParam !== undefined && { EXTRACTOR_MODE_PARAMETER: extractorParam }),
      },
    });
    const fn = this.function;

    allow(fn, API_IMPORTS_TABLE_ACTIONS, [
      mainTable.tableArn,
      ...API_IMPORTS_INDEXES.map((index) => `${mainTable.tableArn}/index/${index}`),
    ]);
    // Presigned POST signer: staging keys of imports only. No tagging (the scan gate forbids tags on put), and never
    // `imports/*`: only doc-processor writes there (R-06).
    allow(
      fn,
      ['s3:PutObject'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/imports/*`)],
    );
    // Presigned page GETs: import renditions and the vault page renditions of vault sources.
    allow(
      fn,
      ['s3:GetObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*/pages/*`),
      ],
    );
    // Discard: DeleteObjects of the deterministic keys of the import (no VersionId: noncurrent copies expire).
    allow(
      fn,
      ['s3:DeleteObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/imports/*`),
      ],
    );
    // Submit lists the staging keys of one import to find uploads that never arrived (R-6, `upload_missing`).
    allow(fn, ['s3:ListBucket'], [documents.bucketArn], {
      StringLike: { 's3:prefix': [`${DOCUMENT_PREFIXES.uploads}*/imports/*`] },
    });
    allow(fn, ['kms:GenerateDataKey', 'kms:Decrypt'], [userContentKey.keyArn], viaS3);
    allow(
      fn,
      ['ssm:GetParameter'],
      [
        // cursor-hmac-key: list cursors. email-hmac-key: rate-limit subject hash (NFR-011).
        ssmArnOf(stack, ssmPath(config, 'api', 'cursor-hmac-key')),
        ssmArnOf(stack, ssmPath(config, 'api', 'email-hmac-key')),
        ...(extractorParam !== undefined ? [ssmArnOf(stack, extractorParam)] : []),
      ],
    );
    allow(
      fn,
      ['lambda:InvokeFunction'],
      [
        functionArnOf(stack, config, IMPORTS_NAMES.worker),
        functionArnOf(stack, config, IMPORTS_NAMES.docProcessor),
      ],
    );

    const integration = new HttpLambdaIntegration('ImportsIntegration', fn.fn);
    this.routes = IMPORTS_ROUTES.map(({ method, path }) =>
      props.routes.addRoute({ method, path, integration }),
    );
  }
}

export interface ImportsProps {
  readonly config: ResolvedConfig;
  readonly mainTable: TableRef;
  readonly documents: Bucket;
  readonly userContentKey: IKey;
  /** The `doc-processor` of the Pets construct: receives the 007 grants and the worker name. */
  readonly docProcessor: AppFunction;
  readonly userPool: { readonly userPoolId: string; readonly userPoolArn: string };
  /** SES identity ARN; undefined = no sender (OQ-1): no email, Cognito or messaging grant on the worker. */
  readonly sesIdentityArn: string | undefined;
  readonly configurationSetName: string;
  /** `https://<webHost>` or the CloudFront origin (links in emails). */
  readonly webBaseUrl: string;
}

/** `import-worker`, `imports-failed`, the `scan-completed-imports` rule and the dev extractor-mode parameter. */
export class Imports extends Construct {
  public readonly worker: AppFunction;
  public readonly failedQueue: Queue;
  public readonly rule: EnvScopedRule;
  /** Dev only (`config.imports.extractorModeParameter`). */
  public readonly extractorMode: StringParameter | undefined;

  public constructor(scope: Construct, id: string, props: ImportsProps) {
    super(scope, id);
    const { config, mainTable, documents, userContentKey, docProcessor } = props;
    const stack = Stack.of(this);
    const viaS3 = { StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` } };
    const workerArn = functionArnOf(stack, config, IMPORTS_NAMES.worker);

    // --- imports-failed (no consumer, no alarm) ----------------------------------------------------
    this.failedQueue = new Queue(this, 'ImportsFailedQueue', {
      queueName: resourceName(config, IMPORTS_NAMES.failedQueue),
      encryption: QueueEncryption.SQS_MANAGED,
      retentionPeriod: Duration.days(14),
      enforceSSL: true,
    });

    // --- extractor-mode parameter (dev only; the template value never changes, so a deploy never closes
    //     or reopens a Bedrock window the owner set by hand) -----------------------------------------------
    const extractorParam = config.imports.extractorModeParameter;
    this.extractorMode =
      extractorParam === undefined
        ? undefined
        : new StringParameter(this, 'ExtractorMode', {
            parameterName: extractorParam,
            stringValue: 'fake',
            description:
              'Extractor mode of the import pipeline: fake, or bedrock-until:<ISO time> while the owner opens a window (D17).',
          });

    // --- import-worker --------------------------------------------------------------------------------
    const mailer = props.sesIdentityArn !== undefined;
    const fromEmailParam = ssmPath(config, 'messaging', 'from-email');
    const configSetParam = ssmPath(config, 'messaging', 'configuration-set-name');
    const allowList = (config.emailAllowList ?? []).join(',');
    this.worker = new AppFunction(this, 'Worker', {
      config,
      name: IMPORTS_NAMES.worker,
      metricsContext: 'Imports',
      entry: 'services/api/src/imports/worker/handler.ts',
      memorySize: config.imports.workerMemoryMb,
      timeout: Duration.seconds(IMPORT_WORKER_TIMEOUT_SECONDS),
      description:
        'Extracts the pages of an import with Bedrock, aggregates and proposes (007, ADR-0019).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        DOCUMENTS_BUCKET: documents.bucketName,
        IMPORT_WORKER_FUNCTION_NAME: resourceName(config, IMPORTS_NAMES.worker),
        ...aiGovernanceEnv(config),
        AI_SPEND_GUARD_MICRO_USD: String(config.ai.spendGuardMicroUsd),
        IMPORT_PAGE_CONCURRENCY: String(config.imports.pageConcurrency),
        WEB_BASE_URL: props.webBaseUrl,
        // The worker sends the email only when MESSAGING_FROM_EMAIL_PARAM is set (notify.ts): unset without a sender.
        ...(mailer && {
          USER_POOL_ID: props.userPool.userPoolId,
          MESSAGING_FROM_EMAIL_PARAM: fromEmailParam,
          MESSAGING_CONFIGURATION_SET_PARAM: configSetParam,
          ...(allowList !== '' && { EMAIL_ALLOW_LIST: allowList }),
        }),
      },
    });
    const worker = this.worker;
    // Lambda retries a throttled asynchronous invoke itself up to maxEventAge, so a full account concurrency only
    // delays an import (ADR-0019). No reserved concurrency (account limit 10).
    worker.fn.configureAsyncInvoke({
      retryAttempts: 2,
      maxEventAge: Duration.hours(6),
      onFailure: new SqsDestination(this.failedQueue),
    });
    allow(worker, IMPORT_WORKER_TABLE_ACTIONS, [
      mainTable.tableArn,
      ...IMPORT_WORKER_INDEXES.map((index) => `${mainTable.tableArn}/index/${index}`),
    ]);
    // Reads the page renditions only: no PutObject, no tagging, no delete.
    allow(
      worker,
      ['s3:GetObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*/pages/*`),
      ],
    );
    allow(worker, ['kms:Decrypt'], [userContentKey.keyArn], viaS3);
    // Continuation: asynchronous invoke of itself, by literal ARN (a token would be a role <-> function cycle).
    allow(worker, ['lambda:InvokeFunction'], [workerArn]);
    for (const statement of bedrockStatements(stack, config.ai))
      worker.fn.addToRolePolicy(statement);
    if (mailer) {
      allow(worker, IMPORT_WORKER_COGNITO_ACTIONS, [props.userPool.userPoolArn]);
      allow(
        worker,
        ['ssm:GetParameters'],
        [ssmArnOf(stack, fromEmailParam), ssmArnOf(stack, configSetParam)],
      );
      allow(
        worker,
        ['ses:SendEmail'],
        [
          props.sesIdentityArn,
          stack.formatArn({
            service: 'ses',
            resource: 'configuration-set',
            resourceName: props.configurationSetName,
          }),
        ].filter((arn): arn is string => arn !== undefined),
      );
    }

    // --- doc-processor: 007 grants ---------------------------------------------------------------------
    // The function-level on-failure destination of doc-processor stays `pets-failed` (one asynchronous config per
    // function, R-12): the originals invoke and the rule target use the shared destination and the imports DLQ.
    docProcessor.fn.addEnvironment(
      'IMPORT_WORKER_FUNCTION_NAME',
      resourceName(config, IMPORTS_NAMES.worker),
    );
    // The originals branch reads the import partition (`getImportDetail`, `queryPageResults`, `queryProposals`).
    allow(docProcessor, ['dynamodb:Query'], [mainTable.tableArn]);
    // Staging read (pinned version) and clean-up of an import upload.
    allow(
      docProcessor,
      ['s3:GetObject', 's3:GetObjectVersion', 's3:DeleteObject', 's3:DeleteObjectVersion'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/imports/*`)],
    );
    // Import outputs: written clean (the only tag key allowed on the put is `scan-status`), read and removed here.
    allow(
      docProcessor,
      ['s3:PutObject', 's3:PutObjectTagging'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*`)],
      { 'ForAllValues:StringEquals': { 's3:RequestObjectTagKeys': ['scan-status'] } },
    );
    allow(
      docProcessor,
      ['s3:GetObject', 's3:DeleteObject'],
      [documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*`)],
    );
    allow(docProcessor, ['lambda:InvokeFunction'], [workerArn]);

    // --- scan-completed-imports rule -> doc-processor (disjoint from the photo and document rules) --------
    this.rule = new EnvScopedRule(this, 'ScanCompletedImportsRule', {
      config,
      name: IMPORTS_NAMES.rule,
      description:
        `Sends ${config.envName} ScanCompleted events of import staging keys to doc-processor ` +
        '(FR-123, NFR-012).',
      eventPattern: {
        source: [AV_EVENT_SOURCE],
        detailType: [SCAN_COMPLETED_DETAIL_TYPE],
        detail: {
          env: [config.envName],
          bucket: [bucketName(config, BUCKET_NAMES.documents)],
          key: [{ wildcard: IMPORT_STAGING_KEY_WILDCARD }],
        },
      },
      targets: [
        new LambdaFunction(docProcessor.fn, {
          retryAttempts: 2,
          maxEventAge: Duration.hours(1),
          deadLetterQueue: this.failedQueue,
        }),
      ],
    });
  }
}
