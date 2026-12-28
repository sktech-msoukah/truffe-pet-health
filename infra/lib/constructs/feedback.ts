// 008 AI governance and feedback: `api-feedback` and its 5 routes (T025, plan "Lambda functions", iam-precheck F-1..F-4)
// [US-072] [FR-199] [FR-211] [FR-212] [NFR-011] [NFR-013] [NFR-031]
//
// - One `AppFunction` (512 MB / 10 s, 30-day log group, no reserved or provisioned concurrency: account limit 10), five
//   routes on the JWT authorizer. The staff routes check the role in code (`staff: { roles }`, 404 otherwise).
// - Permissions only through exact `addToRolePolicy` statements: no `table.grant*`, `bucket.grantRead` or
//   `key.grantDecrypt` (they add `index/*`, `DeleteItem`, `BatchWriteItem`, `List*`, bucket-wide resources). The main table
//   statement carries a `dynamodb:LeadingKeys` allow-list (H-1) and a `Null` guard, on the table ARN only.
// - The FR-212 exception (architecture section 6): `s3:GetObject` on the page renditions only. No `PutObject`, no tagging,
//   no `DeleteObject`, no `ListBucket` (a missing key reads as 403 and is mapped to `page_unavailable`), no Bedrock, no SES.
import { Duration, Stack } from 'aws-cdk-lib';
import { MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import { HttpMethod, type HttpRoute } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import type { IKey } from 'aws-cdk-lib/aws-kms';
import type { Bucket } from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';
import type { ResolvedConfig } from '../../config/index.ts';
import { ssmPath } from '../naming.ts';
import type { ApiRoutes } from './api-routes.ts';
import { AppFunction } from './app-function.ts';
import { DOCUMENT_PREFIXES } from './buckets.ts';

export const FEEDBACK_FUNCTION_NAME = 'api-feedback';
export const API_FEEDBACK_MEMORY_MB = 512;
export const API_FEEDBACK_TIMEOUT_SECONDS = 10;

/** The 5 routes of `api-feedback` (contracts/openapi.yaml of 008), all on the JWT authorizer. */
export const FEEDBACK_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.POST, path: '/v1/feedback' },
  { method: HttpMethod.GET, path: '/v1/admin/feedback' },
  { method: HttpMethod.GET, path: '/v1/admin/feedback/{userId}/{feedbackId}' },
  { method: HttpMethod.GET, path: '/v1/admin/feedback/{userId}/{feedbackId}/page' },
  { method: HttpMethod.POST, path: '/v1/admin/feedback/{userId}/{feedbackId}/resolve' },
];

/**
 * Partitions of the main table `api-feedback` may touch (iam-precheck F-1): the user partition (profile for the session
 * guard, feedback items, vault `DOC#` for the page decision), the import partition (report ownership: `META`, `PROP#`,
 * `FILE#`) and the rate-limit windows. Pet, config, spend and deletion partitions are denied at the IAM layer.
 * A backend task that reads another partition extends this list explicitly; the condition is never dropped.
 */
export const FEEDBACK_LEADING_KEYS = ['USER#*', 'IMPORT#*', 'RATE#*'] as const;

/** Write partitions (L-1): the feedback items and the rate-limit windows only; the import partition is read-only. */
export const FEEDBACK_WRITE_LEADING_KEYS = ['USER#*', 'RATE#*'] as const;

/** Main table read actions of `api-feedback`: no `Scan`. */
export const FEEDBACK_READ_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
] as const;
/** Main table write actions: no `DeleteItem`, no `BatchWriteItem`, no `ConditionCheckItem`. */
export const FEEDBACK_WRITE_ACTIONS = ['dynamodb:PutItem', 'dynamodb:UpdateItem'] as const;
/** All main table actions of `api-feedback`. */
export const FEEDBACK_MAIN_ACTIONS = [...FEEDBACK_READ_ACTIONS, ...FEEDBACK_WRITE_ACTIONS] as const;

/** Cognito actions of the staff guard (user pool ARN only). */
export const FEEDBACK_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminListGroupsForUser',
] as const;

/** Sids of the statements of the `api-feedback` role (asserted by `infra/test/feedback.test.ts`). */
export const FEEDBACK_SIDS = {
  main: 'MainItems',
  mainWrite: 'MainWrites',
  gsi2: 'MainGsi2',
  audit: 'AuditAppend',
  pages: 'PageRenditions',
  kms: 'KmsViaS3',
  ssm: 'Ssm',
  cognito: 'StaffGuard',
} as const;

export interface ApiFeedbackProps {
  readonly config: ResolvedConfig;
  readonly routes: ApiRoutes;
  readonly mainTable: { readonly tableName: string; readonly tableArn: string };
  readonly auditTable: { readonly tableName: string; readonly tableArn: string };
  readonly documents: Bucket;
  readonly userContentKey: IKey;
  readonly userPool: { readonly userPoolId: string; readonly userPoolArn: string };
}

/** `api-feedback` and its 5 routes (Api stack). */
export class ApiFeedback extends Construct {
  public readonly function: AppFunction;
  public readonly routes: readonly HttpRoute[];

  public constructor(scope: Construct, id: string, props: ApiFeedbackProps) {
    super(scope, id);
    const { config, mainTable, auditTable, documents, userContentKey, userPool } = props;
    const stack = Stack.of(this);
    const ssmArn = (name: string): string =>
      stack.formatArn({ service: 'ssm', resource: 'parameter', resourceName: name.slice(1) });

    this.function = new AppFunction(this, 'Function', {
      config,
      name: FEEDBACK_FUNCTION_NAME,
      metricsContext: 'Feedback',
      entry: 'services/api/src/feedback/handler.ts',
      memorySize: API_FEEDBACK_MEMORY_MB,
      timeout: Duration.seconds(API_FEEDBACK_TIMEOUT_SECONDS),
      description: 'Feedback routes: submit, inbox, detail, page view, resolve (008).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        DOCUMENTS_BUCKET: documents.bucketName,
        USER_POOL_ID: userPool.userPoolId,
      },
    });
    const fn = this.function.fn;
    const add = (
      sid: string,
      actions: readonly string[],
      resources: string[],
      conditions?: Record<string, Record<string, unknown>>,
    ): void => {
      fn.addToRolePolicy(
        new PolicyStatement({
          sid,
          effect: Effect.ALLOW,
          actions: [...actions],
          resources,
          ...(conditions && { conditions }),
        }),
      );
    };

    // Table ARN only (never `index/*`), allow-listed partitions, and a `Null` guard so a request with no leading key
    // is denied instead of unconstrained (same shape as the 002 F-02 statement of `api-admin`).
    add(FEEDBACK_SIDS.main, FEEDBACK_READ_ACTIONS, [mainTable.tableArn], {
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...FEEDBACK_LEADING_KEYS] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });
    // L-1: writes never reach the import partition (report ownership only reads `META`, `PROP#`, `FILE#`).
    add(FEEDBACK_SIDS.mainWrite, FEEDBACK_WRITE_ACTIONS, [mainTable.tableArn], {
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...FEEDBACK_WRITE_LEADING_KEYS] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });
    // The inbox reads GSI2 (`FEEDBACK#open|resolved`), a KEYS_ONLY index: keys only, items stay bound by LeadingKeys.
    add(FEEDBACK_SIDS.gsi2, ['dynamodb:Query'], [`${mainTable.tableArn}/index/${MAIN_INDEX.GSI2}`]);
    // Append only: the standalone `feedback.viewed` / `feedback.page_viewed` puts and the audit item of the resolve
    // transaction. No `Query`, no index; the boundary denies Update/Delete/BatchWrite on the audit table.
    add(FEEDBACK_SIDS.audit, ['dynamodb:PutItem'], [auditTable.tableArn]);
    // FR-212: the presign signer and `HeadObject` (authorised as GetObject), page renditions only.
    add(
      FEEDBACK_SIDS.pages,
      ['s3:GetObject'],
      [
        documents.arnForObjects(`${DOCUMENT_PREFIXES.imports}*/pages/*`),
        documents.arnForObjects(`${DOCUMENT_PREFIXES.vault}*/pages/*`),
      ],
    );
    // Decrypt only, through S3: the role never writes (no GenerateDataKey).
    add(FEEDBACK_SIDS.kms, ['kms:Decrypt'], [userContentKey.keyArn], {
      StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` },
    });
    // cursor-hmac-key: signed inbox cursor. email-hmac-key: root of the rate-limit subject hash (`initRateLimitDeps`).
    add(
      FEEDBACK_SIDS.ssm,
      ['ssm:GetParameter'],
      [
        ssmArn(ssmPath(config, 'api', 'cursor-hmac-key')),
        ssmArn(ssmPath(config, 'api', 'email-hmac-key')),
      ],
    );
    add(FEEDBACK_SIDS.cognito, FEEDBACK_COGNITO_ACTIONS, [userPool.userPoolArn]);

    const integration = new HttpLambdaIntegration('FeedbackIntegration', fn);
    this.routes = FEEDBACK_ROUTES.map(({ method, path }) =>
      props.routes.addRoute({ method, path, integration }),
    );
  }
}
