// Api stack: HTTP API, JWT authorizer, platform routes (T050). Depends on Auth, Data and Web (plan D7).
// [PLT-04] [PLT-09] [PFR-013] [PFR-014] [NFR-005] [NFR-009]
//
// - API `truffe-pet-health-<env>-api`, default stage `$default` (auto deploy) with stage throttling
//   (config.apiThrottle) and a tighter route throttle on `GET /v1/health` (rate 5 / burst 10).
// - JWT authorizer: issuer = the user pool, audience = the web client id (Auth stack, weak
//   cross-stack references). Routes only through `ApiRoutes.addRoute`, so the authorizer is
//   attached by default and only PUBLIC_ROUTES may skip it.
// - Access logs (plan D16): JSON to `/truffe-pet-health/<env>/api-access`, 30 days, with no source
//   IP and no user agent (personal data).
// - CORS: explicit origins (web origin + `config.extraCorsOrigins`), never `*`.
// - Domain mode (ADR-0014): regional ACM certificate in the stack region, `DomainName` TLS 1.2,
//   mapping to `$default`, Route 53 alias. The `execute-api` URL stays enabled (smoke test).
import { ArnFormat, CfnOutput, Duration, Stack } from 'aws-cdk-lib';
import { AUDIT_INDEX, MAIN_INDEX } from '@truffe-pet-health/shared/model/keys';
import {
  type CfnStage,
  CorsHttpMethod,
  DomainName,
  EndpointType,
  HttpApi,
  HttpMethod,
  SecurityPolicy,
} from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { Certificate, CertificateValidation } from 'aws-cdk-lib/aws-certificatemanager';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import { ARecord, PublicHostedZone, RecordTarget } from 'aws-cdk-lib/aws-route53';
import { ApiGatewayv2DomainProperties } from 'aws-cdk-lib/aws-route53-targets';
import type { Construct } from 'constructs';
import { ApiRoutes } from '../constructs/api-routes.ts';
import { AppFunction } from '../constructs/app-function.ts';
import { DOCUMENT_PREFIXES } from '../constructs/buckets.ts';
import { ApiFeedback } from '../constructs/feedback.ts';
import {
  aiGovernanceEnv,
  ApiImports,
  IMPORT_CREATE_ROUTE_KEY,
  IMPORT_CREATE_THROTTLE,
} from '../constructs/imports.ts';
import { Metrics } from '../constructs/metrics.ts';
import { Reports, REPORTS_ROUTE_KEY } from '../constructs/reports.ts';
import { PUBLIC_RULES_ROUTE_KEY, Rules } from '../constructs/rules.ts';
import type { IQueue } from 'aws-cdk-lib/aws-sqs';
import { Travel } from '../constructs/travel.ts';
import { logGroupName, resourceName, ssmPath } from '../naming.ts';
import { AppStack, type AppStackProps } from './app-stack.ts';
import type { AuthStack } from './auth-stack.ts';
import type { DataStack } from './data-stack.ts';
import type { WebStack } from './web-stack.ts';

export interface ApiStackProps extends AppStackProps {
  readonly auth: AuthStack;
  readonly data: DataStack;
  /** For the CORS origin in fallback mode (plan D7). */
  readonly web: WebStack;
}

/** Throttle of `GET /v1/health` (PFR-013), the same in every env. */
export const HEALTH_THROTTLE = { rateLimit: 5, burstLimit: 10 } as const;
/** Route key of the health check (stage `RouteSettings` key). */
export const HEALTH_ROUTE_KEY = 'GET /v1/health';
/** Route keys of the public sign-up routes (001, FR-001, NFR-011). */
export const SIGN_UP_ROUTE_KEY = 'POST /v1/auth/sign-up';
export const RESEND_CODE_ROUTE_KEY = 'POST /v1/auth/resend-code';
/** Throttle of the public auth routes (rate 2 / burst 5). */
export const AUTH_PUBLIC_THROTTLE = { rateLimit: 2, burstLimit: 5 } as const;

/** The 10 routes of `api-identity` (contracts/openapi.yaml of 001). */
export const IDENTITY_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.POST, path: '/v1/auth/sign-up' },
  { method: HttpMethod.POST, path: '/v1/auth/resend-code' },
  { method: HttpMethod.GET, path: '/v1/me/session' },
  { method: HttpMethod.PUT, path: '/v1/me/language' },
  { method: HttpMethod.POST, path: '/v1/me/password' },
  { method: HttpMethod.POST, path: '/v1/me/sign-out-all' },
  { method: HttpMethod.POST, path: '/v1/me/mfa/setup' },
  { method: HttpMethod.POST, path: '/v1/me/mfa/enable' },
  { method: HttpMethod.POST, path: '/v1/me/mfa/disable' },
  { method: HttpMethod.POST, path: '/v1/me/consents' },
];

/** Cognito admin actions of `api-identity` (on the pool ARN only). */
export const IDENTITY_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminUpdateUserAttributes',
  'cognito-idp:AdminUserGlobalSignOut',
  'cognito-idp:AdminSetUserMFAPreference',
  'cognito-idp:AdminSetUserPassword',
  'cognito-idp:AdminInitiateAuth',
  'cognito-idp:AdminRespondToAuthChallenge',
  // Staff MFA rule (002): groups read live.
  'cognito-idp:AdminListGroupsForUser',
] as const;

/** Cognito admin actions of `identity-signup-replay` (pool ARN only; `SignUp` is unauthenticated, D19). */
export const REPLAY_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminDeleteUser',
] as const;

/** The 10 routes of `api-account` (contracts/openapi.yaml of 002). */
export const ACCOUNT_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/me/preferences' },
  { method: HttpMethod.PUT, path: '/v1/me/preferences' },
  { method: HttpMethod.POST, path: '/v1/me/email-change' },
  { method: HttpMethod.POST, path: '/v1/me/email-change/verify' },
  { method: HttpMethod.POST, path: '/v1/me/exports' },
  { method: HttpMethod.GET, path: '/v1/me/exports' },
  { method: HttpMethod.GET, path: '/v1/me/exports/{exportId}' },
  { method: HttpMethod.GET, path: '/v1/me/exports/{exportId}/download' },
  { method: HttpMethod.POST, path: '/v1/me/deletion' },
  { method: HttpMethod.POST, path: '/v1/me/acceptances' },
];

/** The 15 routes of `api-admin` (12 from 002 + the 2 AI configuration routes of 008 + the metrics route of 011; staff only; all on the JWT authorizer). */
export const ADMIN_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/admin/me' },
  { method: HttpMethod.POST, path: '/v1/admin/users/search' },
  { method: HttpMethod.GET, path: '/v1/admin/users/{userId}' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/disable' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/enable' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/resend-verification' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/quota-reset' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/suppression-clear' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/mfa-reset' },
  { method: HttpMethod.POST, path: '/v1/admin/users/{userId}/deletion' },
  { method: HttpMethod.PUT, path: '/v1/admin/users/{userId}/roles' },
  { method: HttpMethod.GET, path: '/v1/admin/audit' },
  { method: HttpMethod.GET, path: '/v1/admin/ai-config' },
  { method: HttpMethod.PUT, path: '/v1/admin/ai-config' },
  { method: HttpMethod.GET, path: '/v1/admin/metrics' },
];

/** The 19 routes of `api-pets` (contracts/openapi.yaml of 003). */
export const PETS_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/pets' },
  { method: HttpMethod.POST, path: '/v1/pets' },
  { method: HttpMethod.POST, path: '/v1/pets/identification-check' },
  { method: HttpMethod.GET, path: '/v1/pets/{petId}' },
  { method: HttpMethod.PATCH, path: '/v1/pets/{petId}' },
  { method: HttpMethod.PUT, path: '/v1/pets/{petId}/identification' },
  { method: HttpMethod.DELETE, path: '/v1/pets/{petId}/identification' },
  { method: HttpMethod.PUT, path: '/v1/pets/{petId}/passport' },
  { method: HttpMethod.DELETE, path: '/v1/pets/{petId}/passport' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/status' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/deletion' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/photo/uploads' },
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/photo/uploads/{photoId}' },
  { method: HttpMethod.PUT, path: '/v1/pets/{petId}/photo/crop' },
  { method: HttpMethod.DELETE, path: '/v1/pets/{petId}/photo' },
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/weights' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/weights' },
  { method: HttpMethod.PUT, path: '/v1/pets/{petId}/weights/{weightId}' },
  { method: HttpMethod.DELETE, path: '/v1/pets/{petId}/weights/{weightId}' },
];

/** Photo upload route: rate 2 / burst 5 (plan 003, NFR-011); the stage default stays 10/20. */
export const PET_PHOTO_UPLOAD_ROUTE_KEY = 'POST /v1/pets/{petId}/photo/uploads';
export const PET_PHOTO_UPLOAD_THROTTLE = { rateLimit: 2, burstLimit: 5 } as const;

/** Main table actions of `api-pets` (plan 003 Lambda table); no Scan, no PartiQL. */
export const PETS_TABLE_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:Query',
  'dynamodb:ConditionCheckItem',
  // FR-099 listener (004, plan D15): cancels the NE# entries of a pet that became deceased or rehomed.
  'dynamodb:BatchWriteItem',
] as const;

/** Public one-click unsubscribe (004, FR-103): route throttle rate 1 / burst 5 (NFR-011). */
export const UNSUBSCRIBE_ROUTE_KEY = 'POST /v1/email/unsubscribe';
export const UNSUBSCRIBE_THROTTLE = { rateLimit: 1, burstLimit: 5 } as const;

/** The routes of `api-reminders` (contracts/openapi.yaml of 004): 18 on the JWT authorizer + 1 public. */
export const REMINDERS_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/calendar' },
  { method: HttpMethod.GET, path: '/v1/calendar/filter' },
  { method: HttpMethod.PUT, path: '/v1/calendar/filter' },
  { method: HttpMethod.GET, path: '/v1/reminders' },
  { method: HttpMethod.POST, path: '/v1/reminders' },
  { method: HttpMethod.GET, path: '/v1/reminders/{seriesId}' },
  { method: HttpMethod.DELETE, path: '/v1/reminders/{seriesId}' },
  { method: HttpMethod.POST, path: '/v1/reminders/{seriesId}/cancel' },
  { method: HttpMethod.GET, path: '/v1/occurrences/{occurrenceId}' },
  { method: HttpMethod.PATCH, path: '/v1/occurrences/{occurrenceId}' },
  { method: HttpMethod.POST, path: '/v1/occurrences/{occurrenceId}/done' },
  { method: HttpMethod.POST, path: '/v1/occurrences/{occurrenceId}/snooze' },
  { method: HttpMethod.DELETE, path: '/v1/occurrences/{occurrenceId}/snooze' },
  { method: HttpMethod.POST, path: '/v1/occurrences/{occurrenceId}/skip' },
  { method: HttpMethod.POST, path: '/v1/occurrences/{occurrenceId}/reschedule' },
  { method: HttpMethod.GET, path: '/v1/notifications' },
  { method: HttpMethod.GET, path: '/v1/notifications/unread-count' },
  { method: HttpMethod.POST, path: '/v1/notifications/read' },
  { method: HttpMethod.POST, path: '/v1/email/unsubscribe' },
];

/** `GET /v1/dashboard` (005, AP-18): served by the existing `api-reminders` function, JWT authorizer, no new grant. */
export const DASHBOARD_ROUTE: { method: HttpMethod; path: string } = {
  method: HttpMethod.GET,
  path: '/v1/dashboard',
};

/** The 11 routes of `api-records` (contracts/openapi.yaml of 005 and 009), all on the JWT authorizer. */
export const RECORDS_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/records' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/records' },
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/records/{recordId}' },
  { method: HttpMethod.PATCH, path: '/v1/pets/{petId}/records/{recordId}' },
  { method: HttpMethod.DELETE, path: '/v1/pets/{petId}/records/{recordId}' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/records/{recordId}/stop' },
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/records/{recordId}/doses' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/records/{recordId}/complete' },
  { method: HttpMethod.POST, path: '/v1/pets/{petId}/records/{recordId}/cancel' },
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/health-status' },
  // 009 (T018): rabies status computed on read; same function, same grants (pet partition, RULES# items).
  { method: HttpMethod.GET, path: '/v1/pets/{petId}/rabies-status' },
];

/** Main table actions of `api-reminders` (plan 004, D17); no Scan, no PartiQL. `TransactWriteItems` has no IAM action of its own. */
export const REMINDERS_TABLE_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  'dynamodb:Query',
  'dynamodb:ConditionCheckItem',
] as const;

/**
 * Main table actions of `api-records` (005, R-1/R-9/A10/A11). BatchWriteItem: the reused 004 `deleteSeries`
 * loop. No Scan, no PartiQL, and no `TransactWriteItems` (not an IAM action).
 */
export const RECORDS_TABLE_ACTIONS = REMINDERS_TABLE_ACTIONS;

/** The 10 routes of `api-documents` (contracts/openapi.yaml of 006), all on the JWT authorizer. */
export const DOCUMENTS_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/documents' },
  { method: HttpMethod.POST, path: '/v1/documents/uploads' },
  { method: HttpMethod.GET, path: '/v1/documents/usage' },
  { method: HttpMethod.GET, path: '/v1/documents/{docId}' },
  { method: HttpMethod.PATCH, path: '/v1/documents/{docId}' },
  { method: HttpMethod.DELETE, path: '/v1/documents/{docId}' },
  { method: HttpMethod.GET, path: '/v1/documents/{docId}/view' },
  { method: HttpMethod.GET, path: '/v1/documents/{docId}/download' },
  { method: HttpMethod.PUT, path: '/v1/pets/{petId}/records/{recordId}/documents/{docId}' },
  { method: HttpMethod.DELETE, path: '/v1/pets/{petId}/records/{recordId}/documents/{docId}' },
];

/** The 6 routes of `api-contacts` (contracts/openapi.yaml of 006), all on the JWT authorizer. */
export const CONTACTS_ROUTES: readonly { method: HttpMethod; path: string }[] = [
  { method: HttpMethod.GET, path: '/v1/contacts' },
  { method: HttpMethod.POST, path: '/v1/contacts' },
  { method: HttpMethod.GET, path: '/v1/contacts/{contactId}' },
  { method: HttpMethod.PATCH, path: '/v1/contacts/{contactId}' },
  { method: HttpMethod.DELETE, path: '/v1/contacts/{contactId}' },
  { method: HttpMethod.PUT, path: '/v1/pets/{petId}/primary-vet' },
];

/** Document upload route: rate 2 / burst 5 (plan 006, NFR-011); the stage default stays 10/20. */
export const DOCUMENT_UPLOAD_ROUTE_KEY = 'POST /v1/documents/uploads';
export const DOCUMENT_UPLOAD_THROTTLE = { rateLimit: 2, burstLimit: 5 } as const;

/**
 * Main table actions of `api-documents` (006 iam-precheck section 9). No Scan, no PartiQL, and no
 * `TransactWriteItems` (not an IAM action).
 */
export const DOCUMENTS_TABLE_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:ConditionCheckItem',
] as const;

/** Main table actions of `api-contacts` (006 iam-precheck section 9): no BatchWriteItem, no S3, no KMS. */
export const CONTACTS_TABLE_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:Query',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:ConditionCheckItem',
] as const;

/** Cognito admin actions of `api-account` (pool ARN only). No `AdminDeleteUser` (001 D19). */
export const ACCOUNT_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminUpdateUserAttributes',
  'cognito-idp:AdminInitiateAuth',
  'cognito-idp:AdminRespondToAuthChallenge',
  'cognito-idp:AdminUserGlobalSignOut',
] as const;

/** Cognito admin actions of `api-admin` (pool ARN only). No `AdminDeleteUser`. */
export const ADMIN_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminListGroupsForUser',
  'cognito-idp:AdminAddUserToGroup',
  'cognito-idp:AdminRemoveUserFromGroup',
  'cognito-idp:AdminDisableUser',
  'cognito-idp:AdminEnableUser',
  'cognito-idp:AdminSetUserMFAPreference',
  'cognito-idp:AdminUserGlobalSignOut',
] as const;

/**
 * Partitions of the main table `api-admin` may write (FR-191, `dynamodb:LeadingKeys`, F-02). `CONFIG#*` stays writable
 * (the AI configuration PUT). `AISPEND#*` (008 spend gauge) moved to the read-only statement in 011 (FU8-04: the role
 * only ever reads it). `SYS#*` (global data-model section 11) is deliberately absent: no `api-admin` code reads it (DM-8).
 */
export const ADMIN_LEADING_KEYS = ['USER#*', 'DELETION#*', 'RATE#*', 'CONFIG#*'] as const;

/** Partitions `api-admin` only reads (011, iam-precheck section 3): the spend gauge and the operations metrics. */
export const ADMIN_READ_ONLY_LEADING_KEYS = ['AISPEND#*', 'METRICS#*'] as const;
export const ADMIN_READ_ONLY_SID = 'AdminReadOnlyPartitions';

/** Email change and deletion routes: rate 2 / burst 5 (NFR-011). */
export const ACCOUNT_SENSITIVE_THROTTLE = { rateLimit: 2, burstLimit: 5 } as const;
export const ACCOUNT_SENSITIVE_ROUTE_KEYS = [
  'POST /v1/me/deletion',
  'POST /v1/me/email-change',
  'POST /v1/me/email-change/verify',
] as const;
/** Back-office routes: rate 2 / burst 10. */
export const ADMIN_THROTTLE = { rateLimit: 2, burstLimit: 10 } as const;

/** Headers a browser may send (PFR-013). */
export const CORS_ALLOW_HEADERS = [
  'authorization',
  'content-type',
  'idempotency-key',
  'if-match',
  'x-correlation-id',
] as const;
/** Response headers the browser may read (PFR-013). */
export const CORS_EXPOSE_HEADERS = ['etag', 'x-correlation-id'] as const;

/**
 * Access log fields (plan D16). No `$context.identity.sourceIp`, no `$context.identity.userAgent`:
 * logs must hold no personal data.
 */
export const ACCESS_LOG_FORMAT: Readonly<Record<string, string>> = {
  requestId: '$context.requestId',
  routeKey: '$context.routeKey',
  status: '$context.status',
  responseLatency: '$context.responseLatency',
  integrationLatency: '$context.integrationLatency',
  integrationErrorMessage: '$context.integrationErrorMessage',
  responseLength: '$context.responseLength',
  requestTime: '$context.requestTime',
};

/** `TruffePetHealth-<Env>-Api`: HTTP API, JWT authorizer, `api-platform` function, custom domain. */
export class ApiStack extends AppStack {
  public readonly auth: AuthStack;
  public readonly data: DataStack;
  public readonly web: WebStack;
  public readonly httpApi: HttpApi;
  public readonly routes: ApiRoutes;
  public readonly platformFunction: AppFunction;
  public readonly identityFunction: AppFunction;
  /** User self-service: preferences, email change, exports, deletion, acceptances (002). */
  public readonly accountFunction: AppFunction;
  /** Back office (002), staff only. */
  public readonly adminFunction: AppFunction;
  /** Pets, identification, passport, photo and weights (003, plan D1). */
  public readonly petsFunction: AppFunction;
  /** Calendar, reminders, occurrences, notification centre, public unsubscribe (004). */
  public readonly remindersFunction: AppFunction;
  public readonly recordsFunction: AppFunction;
  /** Documents vault: upload, list, view, link (006). */
  public readonly documentsFunction: AppFunction;
  /** Vet and care contacts, primary vet (006). */
  public readonly contactsFunction: AppFunction;
  /** AI import and review: upload, submit, review, confirm, reminder proposals (007). */
  public readonly importsFunction: AppFunction;
  public readonly feedbackFunction: AppFunction;
  /** Rules back office and public rules page (009). */
  public readonly rulesFunction: AppFunction;
  /** Daily staleness check of the rules (009, CD-1). */
  public readonly rulesJob: AppFunction;
  /** Travel readiness API (010, 9 routes). */
  public readonly travelFunction: AppFunction;
  /** Stream and fan-out re-evaluator of the travel plans (010, CD-1). */
  public readonly tripReevaluator: AppFunction;
  /** Failure queue of the trip re-evaluator (011 launch alarm CD-6 d). */
  public readonly tripFailedQueue: IQueue;
  /** Health summary PDF (011, CD-2). */
  public readonly reportsFunction: AppFunction;
  /** Operations metrics aggregator, second stream consumer (011, CD-1). */
  public readonly metricsAggregator: AppFunction;
  /** Async worker of the UNCONFIRMED sign-up replay (D19, CL-03 amendment). */
  public readonly signupReplayFunction: AppFunction;
  public readonly accessLogGroup: LogGroup;
  /** Custom domain, domain mode only. */
  public readonly domainName: DomainName | undefined;
  /** Base URL of the API, with a trailing slash (custom domain in domain mode). */
  public readonly apiUrl: string;

  public constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    this.auth = props.auth;
    this.data = props.data;
    this.web = props.web;
    const { config } = this;

    // --- Custom domain (domain mode only, ADR-0014 §4) ---------------------------------------
    const { domain, apiHost } = config;
    let zone: ReturnType<typeof PublicHostedZone.fromPublicHostedZoneAttributes> | undefined;
    if (config.domainMode) {
      if (domain === undefined || apiHost === undefined) {
        throw new Error('ApiStack in domain mode needs domainName and hostedZoneId (ADR-0014).');
      }
      zone = PublicHostedZone.fromPublicHostedZoneAttributes(this, 'HostedZone', {
        hostedZoneId: domain.hostedZoneId,
        zoneName: domain.name,
      });
      const certificate = new Certificate(this, 'ApiCertificate', {
        domainName: apiHost,
        validation: CertificateValidation.fromDns(zone),
      });
      this.domainName = new DomainName(this, 'ApiDomainName', {
        domainName: apiHost,
        certificate,
        endpointType: EndpointType.REGIONAL,
        securityPolicy: SecurityPolicy.TLS_1_2,
      });
    }

    // --- HTTP API ----------------------------------------------------------------------------
    this.httpApi = new HttpApi(this, 'HttpApi', {
      apiName: resourceName(config, 'api'),
      description: 'Truffe HTTP API (JWT authorizer by default, PFR-013).',
      createDefaultStage: true,
      ...(this.domainName && { defaultDomainMapping: { domainName: this.domainName } }),
      corsPreflight: {
        allowOrigins: [props.web.webOrigin, ...config.extraCorsOrigins],
        allowMethods: [
          CorsHttpMethod.GET,
          CorsHttpMethod.POST,
          CorsHttpMethod.PUT,
          CorsHttpMethod.PATCH,
          CorsHttpMethod.DELETE,
          CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: [...CORS_ALLOW_HEADERS],
        exposeHeaders: [...CORS_EXPOSE_HEADERS],
        allowCredentials: false,
        maxAge: Duration.hours(1),
      },
    });

    // --- Access logs + throttling on the default stage ---------------------------------------
    this.accessLogGroup = new LogGroup(this, 'AccessLogGroup', {
      logGroupName: logGroupName(config, 'api-access'),
      retention: RetentionDays.ONE_MONTH,
      removalPolicy: config.removalPolicy,
    });
    const stage = this.httpApi.defaultStage?.node.defaultChild as CfnStage | undefined;
    if (stage === undefined) throw new Error('The HTTP API has no default stage.');
    stage.accessLogSettings = {
      destinationArn: this.accessLogGroup.logGroupArn,
      format: JSON.stringify(ACCESS_LOG_FORMAT),
    };
    stage.defaultRouteSettings = {
      throttlingRateLimit: config.apiThrottle.rateLimit,
      throttlingBurstLimit: config.apiThrottle.burstLimit,
    };
    stage.routeSettings = {
      // `routeSettings` is an untyped map in the L1: its values are rendered verbatim, so the
      // CloudFormation (PascalCase) property names are required here.
      [HEALTH_ROUTE_KEY]: {
        ThrottlingRateLimit: HEALTH_THROTTLE.rateLimit,
        ThrottlingBurstLimit: HEALTH_THROTTLE.burstLimit,
      },
      [SIGN_UP_ROUTE_KEY]: {
        ThrottlingRateLimit: AUTH_PUBLIC_THROTTLE.rateLimit,
        ThrottlingBurstLimit: AUTH_PUBLIC_THROTTLE.burstLimit,
      },
      [RESEND_CODE_ROUTE_KEY]: {
        ThrottlingRateLimit: AUTH_PUBLIC_THROTTLE.rateLimit,
        ThrottlingBurstLimit: AUTH_PUBLIC_THROTTLE.burstLimit,
      },
      ...Object.fromEntries(
        ACCOUNT_SENSITIVE_ROUTE_KEYS.map((key) => [
          key,
          {
            ThrottlingRateLimit: ACCOUNT_SENSITIVE_THROTTLE.rateLimit,
            ThrottlingBurstLimit: ACCOUNT_SENSITIVE_THROTTLE.burstLimit,
          },
        ]),
      ),
      [UNSUBSCRIBE_ROUTE_KEY]: {
        ThrottlingRateLimit: UNSUBSCRIBE_THROTTLE.rateLimit,
        ThrottlingBurstLimit: UNSUBSCRIBE_THROTTLE.burstLimit,
      },
      [PET_PHOTO_UPLOAD_ROUTE_KEY]: {
        ThrottlingRateLimit: PET_PHOTO_UPLOAD_THROTTLE.rateLimit,
        ThrottlingBurstLimit: PET_PHOTO_UPLOAD_THROTTLE.burstLimit,
      },
      [DOCUMENT_UPLOAD_ROUTE_KEY]: {
        ThrottlingRateLimit: DOCUMENT_UPLOAD_THROTTLE.rateLimit,
        ThrottlingBurstLimit: DOCUMENT_UPLOAD_THROTTLE.burstLimit,
      },
      [IMPORT_CREATE_ROUTE_KEY]: {
        ThrottlingRateLimit: IMPORT_CREATE_THROTTLE.rateLimit,
        ThrottlingBurstLimit: IMPORT_CREATE_THROTTLE.burstLimit,
      },
      // 009 (CL-15): the public rules page, rate 5 / burst 10 from config `api.publicRulesThrottle`.
      [PUBLIC_RULES_ROUTE_KEY]: {
        ThrottlingRateLimit: config.api.publicRulesThrottle.rateLimit,
        ThrottlingBurstLimit: config.api.publicRulesThrottle.burstLimit,
      },
      // S-1: CPU-bound render (timeout 15 s), account Lambda concurrency 10: rate x 15 s stays below it.
      ...(config.reports.enabled
        ? {
            [REPORTS_ROUTE_KEY]: {
              ThrottlingRateLimit: config.reports.routeThrottle.rateLimit,
              ThrottlingBurstLimit: config.reports.routeThrottle.burstLimit,
            },
          }
        : {}),
      ...Object.fromEntries(
        ADMIN_ROUTES.map(({ method, path }) => [
          `${method} ${path}`,
          {
            ThrottlingRateLimit: ADMIN_THROTTLE.rateLimit,
            ThrottlingBurstLimit: ADMIN_THROTTLE.burstLimit,
          },
        ]),
      ),
    };

    // --- Authorizer and routes ---------------------------------------------------------------
    const authorizer = new HttpJwtAuthorizer(
      'JwtAuthorizer',
      `https://cognito-idp.${config.region}.amazonaws.com/${props.auth.userPool.userPoolId}`,
      {
        authorizerName: resourceName(config, 'jwt'),
        jwtAudience: [props.auth.webClient.userPoolClientId],
        identitySource: ['$request.header.Authorization'],
      },
    );
    this.routes = new ApiRoutes(this, 'Routes', { httpApi: this.httpApi, authorizer });

    this.platformFunction = new AppFunction(this, 'PlatformFunction', {
      config,
      name: 'api-platform',
      metricsContext: 'Platform',
      entry: 'services/api/src/platform/handler.ts',
      description: 'Platform routes: GET /v1/health (public) and GET /v1/platform/whoami (JWT).',
      // Session guard on every JWT route (001): reads the user profile item.
      environment: { MAIN_TABLE_NAME: props.data.tables.main.tableName },
    });
    props.data.tables.main.grant(this.platformFunction.fn, 'dynamodb:GetItem');
    const integration = new HttpLambdaIntegration('PlatformIntegration', this.platformFunction.fn);
    const healthRoute = this.routes.addRoute({
      method: HttpMethod.GET,
      path: '/v1/health',
      integration,
    });
    // The stage's RouteSettings name the health route by key only (a plain string), which creates no
    // CloudFormation dependency: the stage could be created first and fail with "Unable to find
    // Route by key GET /v1/health" (first dev deploy). Make the ordering explicit.
    this.httpApi.defaultStage?.node.addDependency(healthRoute);
    this.routes.addRoute({ method: HttpMethod.GET, path: '/v1/platform/whoami', integration });

    // --- api-identity (001): 8 routes, one function -------------------------------------------
    const mainTable = props.data.tables.main;
    const auditTable = props.data.tables.audit;
    const fromEmailParam = ssmPath(config, 'messaging', 'from-email');
    const configSetParam = ssmPath(config, 'messaging', 'configuration-set-name');
    const allowList = (config.emailAllowList ?? []).join(',');
    this.signupReplayFunction = new AppFunction(this, 'SignupReplayFunction', {
      config,
      name: 'identity-signup-replay',
      metricsContext: 'Identity',
      entry: 'services/api/src/identity/signup-replay.ts',
      memorySize: 256,
      timeout: Duration.seconds(10),
      description:
        'Async replay of SignUp for an UNCONFIRMED email: AdminDeleteUser + SignUp (D19).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        USER_POOL_ID: props.auth.userPool.userPoolId,
        WEB_CLIENT_ID: props.auth.webClient.userPoolClientId,
      },
    });
    const replayFn = this.signupReplayFunction.fn;
    // Async invoke only: no retry (the password must not outlive 60 s in the queue), no destination, no DLQ.
    replayFn.configureAsyncInvoke({ retryAttempts: 0, maxEventAge: Duration.seconds(60) });
    mainTable.grant(replayFn, 'dynamodb:PutItem', 'dynamodb:UpdateItem');
    replayFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...REPLAY_COGNITO_ACTIONS],
        resources: [props.auth.userPool.userPoolArn],
      }),
    );
    this.identityFunction = new AppFunction(this, 'IdentityFunction', {
      config,
      name: 'api-identity',
      metricsContext: 'Identity',
      entry: 'services/api/src/identity/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(10),
      description: 'Identity routes: sign-up, resend-code, session, language, password, MFA (001).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        USER_POOL_ID: props.auth.userPool.userPoolId,
        WEB_CLIENT_ID: props.auth.webClient.userPoolClientId,
        SERVER_CLIENT_ID: props.auth.serverClient.userPoolClientId,
        SIGNUP_REPLAY_FUNCTION_NAME: this.signupReplayFunction.functionName,
        MESSAGING_FROM_EMAIL_PARAM: fromEmailParam,
        MESSAGING_CONFIGURATION_SET_PARAM: configSetParam,
        ...(allowList !== '' && { EMAIL_ALLOW_LIST: allowList }),
      },
    });
    const idFn = this.identityFunction.fn;
    replayFn.grantInvoke(idFn);
    mainTable.grant(
      idFn,
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
      'dynamodb:Query',
    );
    auditTable.grant(idFn, 'dynamodb:PutItem');
    idFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...IDENTITY_COGNITO_ACTIONS],
        resources: [props.auth.userPool.userPoolArn],
      }),
    );
    const ssmArn = (name: string): string =>
      Stack.of(this).formatArn({
        service: 'ssm',
        resource: 'parameter',
        resourceName: name.slice(1),
      });
    idFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        resources: [ssmArn(ssmPath(config, 'api', 'email-hmac-key'))],
      }),
    );
    idFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameters'],
        resources: [ssmArn(fromEmailParam), ssmArn(configSetParam)],
      }),
    );
    const sesIdentityArn = props.auth.messaging.emailIdentity?.emailIdentityArn;
    if (sesIdentityArn !== undefined) {
      idFn.addToRolePolicy(
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ['ses:SendEmail'],
          resources: [
            sesIdentityArn,
            Stack.of(this).formatArn({
              service: 'ses',
              resource: 'configuration-set',
              resourceName: props.auth.messaging.configurationSetName,
            }),
          ],
        }),
      );
    }
    const identityIntegration = new HttpLambdaIntegration('IdentityIntegration', idFn);
    for (const { method, path } of IDENTITY_ROUTES) {
      const route = this.routes.addRoute({ method, path, integration: identityIntegration });
      // Same stage ordering as the health route (RouteSettings name public routes by key only).
      if (this.routes.publicRouteKeys.includes(`${method} ${path}`)) {
        this.httpApi.defaultStage?.node.addDependency(route);
      }
    }

    // --- api-account and api-admin (002): 10 + 12 routes, all on the JWT authorizer ----------
    // Workflows resources are referenced by their deterministic names (no cross-stack dependency).
    const purgeMachineName = resourceName(config, 'account-purge');
    const purgeMachineArn = Stack.of(this).formatArn({
      service: 'states',
      resource: 'stateMachine',
      resourceName: purgeMachineName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    const exportWorkerName = resourceName(config, 'export-worker');
    const exportWorkerArn = Stack.of(this).formatArn({
      service: 'lambda',
      resource: 'function',
      resourceName: exportWorkerName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    const mailerEnv = {
      MESSAGING_FROM_EMAIL_PARAM: fromEmailParam,
      MESSAGING_CONFIGURATION_SET_PARAM: configSetParam,
      ...(allowList !== '' && { EMAIL_ALLOW_LIST: allowList }),
    };
    const allowMailer = (fn: AppFunction['fn']): void => {
      fn.addToRolePolicy(
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ['ssm:GetParameters'],
          resources: [ssmArn(fromEmailParam), ssmArn(configSetParam)],
        }),
      );
      if (sesIdentityArn !== undefined) {
        fn.addToRolePolicy(
          new PolicyStatement({
            effect: Effect.ALLOW,
            actions: ['ses:SendEmail'],
            resources: [
              sesIdentityArn,
              Stack.of(this).formatArn({
                service: 'ses',
                resource: 'configuration-set',
                resourceName: props.auth.messaging.configurationSetName,
              }),
            ],
          }),
        );
      }
    };
    const hmacKeyArns = [
      ssmArn(ssmPath(config, 'api', 'cursor-hmac-key')),
      ssmArn(ssmPath(config, 'api', 'email-hmac-key')),
    ];

    this.accountFunction = new AppFunction(this, 'AccountFunction', {
      config,
      name: 'api-account',
      metricsContext: 'Account',
      entry: 'services/api/src/account/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(15),
      description:
        'Account routes: preferences, email change, exports, deletion, acceptances (002).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        USER_POOL_ID: props.auth.userPool.userPoolId,
        SERVER_CLIENT_ID: props.auth.serverClient.userPoolClientId,
        WEB_CLIENT_ID: props.auth.webClient.userPoolClientId,
        APP_BASE_URL: props.web.webOrigin,
        ACCOUNT_PURGE_STATE_MACHINE_ARN: purgeMachineArn,
        EXPORT_WORKER_FUNCTION_NAME: exportWorkerName,
        EXPORTS_BUCKET: props.data.buckets.exports.bucketName,
        DOCUMENTS_BUCKET: props.data.buckets.documents.bucketName,
        ...mailerEnv,
      },
    });
    const accFn = this.accountFunction.fn;
    mainTable.grant(
      accFn,
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
      'dynamodb:Query',
      // 004 preferences listener: replanUser (NE# Query + batch put/delete) and the digest entry.
      'dynamodb:BatchWriteItem',
    );
    auditTable.grant(accFn, 'dynamodb:PutItem');
    accFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...ACCOUNT_COGNITO_ACTIONS],
        resources: [props.auth.userPool.userPoolArn],
      }),
    );
    accFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['lambda:InvokeFunction'],
        resources: [exportWorkerArn],
      }),
    );
    accFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['states:StartExecution'],
        resources: [purgeMachineArn],
      }),
    );
    // Presigned GET of an archive: read on `exports/` only, decrypt through the bucket CMK.
    const exportsBucket = props.data.buckets.exports;
    accFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:GetObject'],
        resources: [exportsBucket.arnForObjects('exports/*')],
      }),
    );
    if (exportsBucket.encryptionKey !== undefined) {
      accFn.addToRolePolicy(
        new PolicyStatement({
          effect: Effect.ALLOW,
          actions: ['kms:Decrypt'],
          resources: [exportsBucket.encryptionKey.keyArn],
          conditions: {
            StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` },
          },
        }),
      );
    }
    accFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        resources: hmacKeyArns,
      }),
    );
    allowMailer(accFn);

    this.adminFunction = new AppFunction(this, 'AdminFunction', {
      config,
      name: 'api-admin',
      metricsContext: 'Admin',
      entry: 'services/api/src/admin/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(15),
      description: 'Back-office routes: users, roles, audit log (002, staff only).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        USER_POOL_ID: props.auth.userPool.userPoolId,
        WEB_CLIENT_ID: props.auth.webClient.userPoolClientId,
        SERVER_CLIENT_ID: props.auth.serverClient.userPoolClientId,
        ACCOUNT_PURGE_STATE_MACHINE_ARN: purgeMachineArn,
        ...aiGovernanceEnv(config),
        ...mailerEnv,
        // 011 (CL-15): tells the metrics page whether the aggregator collects ("not collected" otherwise).
        METRICS_AGGREGATOR_ENABLED: String(config.metrics.aggregator.enabled),
      },
    });
    const admFn = this.adminFunction.fn;
    // F-02, statement 1: the main table ARN only (never `index/*`), allow-listed partitions, and a
    // `Null` guard so a request with no leading key is denied instead of unconstrained.
    admFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:UpdateItem', 'dynamodb:PutItem'],
        resources: [mainTable.tableArn],
        conditions: {
          'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...ADMIN_LEADING_KEYS] },
          Null: { 'dynamodb:LeadingKeys': 'false' },
        },
      }),
    );
    // 011: read-only partitions (spend gauge, operations metrics): never a write action.
    admFn.addToRolePolicy(
      new PolicyStatement({
        sid: ADMIN_READ_ONLY_SID,
        effect: Effect.ALLOW,
        actions: ['dynamodb:GetItem', 'dynamodb:Query'],
        resources: [mainTable.tableArn],
        conditions: {
          'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...ADMIN_READ_ONLY_LEADING_KEYS] },
          Null: { 'dynamodb:LeadingKeys': 'false' },
        },
      }),
    );
    // F-02, statement 2: audit table and its two indexes, append and read only, unconditioned.
    admFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['dynamodb:PutItem', 'dynamodb:Query'],
        resources: [
          auditTable.tableArn,
          `${auditTable.tableArn}/index/${AUDIT_INDEX.BY_ACTOR}`,
          `${auditTable.tableArn}/index/${AUDIT_INDEX.BY_TARGET}`,
        ],
      }),
    );
    admFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...ADMIN_COGNITO_ACTIONS],
        resources: [props.auth.userPool.userPoolArn],
      }),
    );
    admFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['states:StartExecution'],
        resources: [purgeMachineArn],
      }),
    );
    // The action has no resource-level permission.
    admFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ses:DeleteSuppressedDestination'],
        resources: ['*'],
      }),
    );
    admFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        resources: hmacKeyArns,
      }),
    );
    allowMailer(admFn);

    const accountIntegration = new HttpLambdaIntegration('AccountIntegration', accFn);
    const adminIntegration = new HttpLambdaIntegration('AdminIntegration', admFn);
    for (const [integration2, list] of [
      [accountIntegration, ACCOUNT_ROUTES],
      [adminIntegration, ADMIN_ROUTES],
    ] as const) {
      for (const { method, path } of list) {
        const route = this.routes.addRoute({ method, path, integration: integration2 });
        // RouteSettings name throttled routes by key only: order the stage after them.
        this.httpApi.defaultStage?.node.addDependency(route);
      }
    }

    // --- api-pets (003): 19 routes, one function (plan D1) -----------------------------------
    // Workflows resources by deterministic name (no cross-stack dependency): doc-processor, pet-purge.
    const docProcessorName = resourceName(config, 'doc-processor');
    const docProcessorArn = Stack.of(this).formatArn({
      service: 'lambda',
      resource: 'function',
      resourceName: docProcessorName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    const petPurgeArn = Stack.of(this).formatArn({
      service: 'states',
      resource: 'stateMachine',
      resourceName: resourceName(config, 'pet-purge'),
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });
    const documentsBucket = props.data.buckets.documents;
    this.petsFunction = new AppFunction(this, 'PetsFunction', {
      config,
      name: 'api-pets',
      metricsContext: 'Pets',
      entry: 'services/api/src/pets/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(10),
      description: 'Pet routes: profiles, identification, passport, photo, weights (003).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        DOCUMENTS_BUCKET: documentsBucket.bucketName,
        DOC_PROCESSOR_FUNCTION_NAME: docProcessorName,
        PET_PURGE_STATE_MACHINE_ARN: petPurgeArn,
      },
    });
    const petsFn = this.petsFunction.fn;
    // Table and the two indexes it reads (GSI1 owner collection, LSI1 sort): literal ARNs, not index/*.
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...PETS_TABLE_ACTIONS],
        resources: [
          mainTable.tableArn,
          `${mainTable.tableArn}/index/${MAIN_INDEX.GSI1}`,
          `${mainTable.tableArn}/index/${MAIN_INDEX.LSI1}`,
        ],
      }),
    );
    // Audit table: append only, the table ARN itself (no index).
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['dynamodb:PutItem'],
        resources: [auditTable.tableArn],
      }),
    );
    // Presigned POST signer (uploads/*/photos/*), presigned GET and removal of renditions (photos/*).
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:PutObject'],
        resources: [documentsBucket.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/photos/*`)],
      }),
    );
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:GetObject', 's3:DeleteObject'],
        resources: [documentsBucket.arnForObjects(`${DOCUMENT_PREFIXES.photos}*`)],
      }),
    );
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.data.foundation.userContentKey.keyArn],
        conditions: { StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` } },
      }),
    );
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['lambda:InvokeFunction'],
        resources: [docProcessorArn],
      }),
    );
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['states:StartExecution'],
        resources: [petPurgeArn],
      }),
    );
    petsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        // email-hmac-key keys the rate-limit subject hash (NFR-011); without it the limiter fails open.
        resources: [
          ssmArn(ssmPath(config, 'api', 'cursor-hmac-key')),
          ssmArn(ssmPath(config, 'api', 'email-hmac-key')),
        ],
      }),
    );
    const petsIntegration = new HttpLambdaIntegration('PetsIntegration', petsFn);
    for (const { method, path } of PETS_ROUTES) {
      const route = this.routes.addRoute({ method, path, integration: petsIntegration });
      // RouteSettings name the throttled photo route by key only: order the stage after it.
      this.httpApi.defaultStage?.node.addDependency(route);
    }

    // --- api-reminders (004): 18 JWT routes + the public unsubscribe, one function ---------------
    this.remindersFunction = new AppFunction(this, 'RemindersFunction', {
      config,
      name: 'api-reminders',
      metricsContext: 'Reminders',
      entry: 'services/api/src/reminders/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(10),
      description:
        'Calendar, reminder series, occurrences, notification centre, email unsubscribe (004).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        AUDIT_TABLE_NAME: auditTable.tableName,
        RULES_PACK_ID: config.rules.packId,
      },
    });
    const remindersFn = this.remindersFunction.fn;
    // Table, GSI1 (calendar and series reads), LSI2 (rabies slots) and LSI1 (010 dashboard/calendar `TRIP#` ranges):
    // literal ARNs, never index/*. No GSI2.
    remindersFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...REMINDERS_TABLE_ACTIONS],
        // 009 (iam-precheck F-3): LSI2 for the dashboard rabies slots (computeRabiesSlots runs AP-12 per pet).
        resources: [
          mainTable.tableArn,
          `${mainTable.tableArn}/index/${MAIN_INDEX.GSI1}`,
          `${mainTable.tableArn}/index/${MAIN_INDEX.LSI2}`,
          // 010 (iam-precheck F-1): AP-84 dashboard and AP-85 calendar read `USER#<sub>` LSI1 `TRIP#` ranges.
          `${mainTable.tableArn}/index/${MAIN_INDEX.LSI1}`,
        ],
      }),
    );
    // Audit table: append only (unsubscribe), the table ARN itself.
    remindersFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['dynamodb:PutItem'],
        resources: [auditTable.tableArn],
      }),
    );
    remindersFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        // cursor-hmac-key: list cursors. email-hmac-key: root of the rate-limit subject hash and of the
        // `unsubscribe` subkey (platform/secrets.ts unsubscribeHmac reads no other parameter) (D17).
        resources: hmacKeyArns,
      }),
    );
    const remindersIntegration = new HttpLambdaIntegration('RemindersIntegration', remindersFn);
    for (const { method, path } of [...REMINDERS_ROUTES, DASHBOARD_ROUTE]) {
      const route = this.routes.addRoute({ method, path, integration: remindersIntegration });
      // RouteSettings name the throttled and public routes by key only: order the stage after them.
      this.httpApi.defaultStage?.node.addDependency(route);
    }

    // --- api-records (005): 10 JWT routes, one function ---------------------------------------------
    this.recordsFunction = new AppFunction(this, 'RecordsFunction', {
      config,
      name: 'api-records',
      metricsContext: 'Records',
      entry: 'services/api/src/records/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(10),
      description:
        'Health records, courses, dose chain, appointments, health status, rabies status (005, 009).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        RULES_PACK_ID: config.rules.packId,
      },
    });
    const recordsFn = this.recordsFunction.fn;
    // Table + LSI1/LSI2 (pet partition reads) + GSI1 (reused 004 cancelSeries/deleteSeries -> ownerPetIds): literal ARNs.
    recordsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...RECORDS_TABLE_ACTIONS],
        resources: [
          mainTable.tableArn,
          `${mainTable.tableArn}/index/${MAIN_INDEX.LSI1}`,
          `${mainTable.tableArn}/index/${MAIN_INDEX.LSI2}`,
          `${mainTable.tableArn}/index/${MAIN_INDEX.GSI1}`,
        ],
      }),
    );
    recordsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        resources: hmacKeyArns,
      }),
    );
    const recordsIntegration = new HttpLambdaIntegration('RecordsIntegration', recordsFn);
    for (const { method, path } of RECORDS_ROUTES) {
      this.routes.addRoute({ method, path, integration: recordsIntegration });
    }

    // --- api-documents (006): 10 JWT routes, one function ------------------------------------------
    this.documentsFunction = new AppFunction(this, 'DocumentsFunction', {
      config,
      name: 'api-documents',
      metricsContext: 'Documents',
      entry: 'services/api/src/documents/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(10),
      description: 'Document vault: presigned upload, list, view, download, record links (006).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
        DOCUMENTS_BUCKET: documentsBucket.bucketName,
      },
    });
    const documentsFn = this.documentsFunction.fn;
    // Table + LSI1 only (pet partition reads): literal ARNs. No LSI2, no GSI1.
    documentsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...DOCUMENTS_TABLE_ACTIONS],
        resources: [mainTable.tableArn, `${mainTable.tableArn}/index/${MAIN_INDEX.LSI1}`],
      }),
    );
    // Presigned POST signer: staging keys of documents only. No PutObjectTagging (the scan gate forbids tags on put).
    documentsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:PutObject'],
        resources: [documentsBucket.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/docs/*`)],
      }),
    );
    // Presigned GET of vault objects. No GetObject on uploads/, no ListBucket.
    documentsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:GetObject'],
        resources: [documentsBucket.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`)],
      }),
    );
    // Deletion without version id (a noncurrent version is kept by the bucket lifecycle).
    documentsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['s3:DeleteObject'],
        resources: [
          documentsBucket.arnForObjects(`${DOCUMENT_PREFIXES.vault}*`),
          documentsBucket.arnForObjects(`${DOCUMENT_PREFIXES.uploads}*/docs/*`),
        ],
      }),
    );
    documentsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
        resources: [props.data.foundation.userContentKey.keyArn],
        conditions: { StringEquals: { 'kms:ViaService': `s3.${config.region}.amazonaws.com` } },
      }),
    );
    documentsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        // cursor-hmac-key: list cursors. email-hmac-key: rate-limit subject hash (NFR-011).
        resources: hmacKeyArns,
      }),
    );
    const documentsIntegration = new HttpLambdaIntegration('DocumentsIntegration', documentsFn);
    for (const { method, path } of DOCUMENTS_ROUTES) {
      const route = this.routes.addRoute({ method, path, integration: documentsIntegration });
      // RouteSettings name the throttled upload route by key only: order the stage after it.
      this.httpApi.defaultStage?.node.addDependency(route);
    }

    // --- api-contacts (006): 6 JWT routes, one function --------------------------------------------
    this.contactsFunction = new AppFunction(this, 'ContactsFunction', {
      config,
      name: 'api-contacts',
      metricsContext: 'Contacts',
      entry: 'services/api/src/contacts/handler.ts',
      memorySize: 512,
      timeout: Duration.seconds(10),
      description: 'Vet and care contacts, primary vet (006).',
      environment: {
        MAIN_TABLE_NAME: mainTable.tableName,
      },
    });
    const contactsFn = this.contactsFunction.fn;
    // Table + LSI1 (contact list, consistent) + GSI1 (pets of a contact): literal ARNs. No S3, no KMS.
    contactsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [...CONTACTS_TABLE_ACTIONS],
        resources: [
          mainTable.tableArn,
          `${mainTable.tableArn}/index/${MAIN_INDEX.LSI1}`,
          `${mainTable.tableArn}/index/${MAIN_INDEX.GSI1}`,
        ],
      }),
    );
    contactsFn.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['ssm:GetParameter'],
        // email-hmac-key only: rate-limit subject hash (no signed cursor, 006-O lists every contact).
        resources: [ssmArn(ssmPath(config, 'api', 'email-hmac-key'))],
      }),
    );
    const contactsIntegration = new HttpLambdaIntegration('ContactsIntegration', contactsFn);
    for (const { method, path } of CONTACTS_ROUTES) {
      this.routes.addRoute({ method, path, integration: contactsIntegration });
    }

    // --- api-imports (007): 14 JWT routes, one function --------------------------------------------
    const imports = new ApiImports(this, 'Imports', {
      config,
      routes: this.routes,
      mainTable,
      documents: documentsBucket,
      userContentKey: props.data.foundation.userContentKey,
    });
    this.importsFunction = imports.function;
    // RouteSettings name the throttled create route by key only: order the stage after the imports routes.
    for (const route of imports.routes) this.httpApi.defaultStage?.node.addDependency(route);

    // --- api-feedback (008): 5 JWT routes, one function (iam-precheck F-1..F-4) ----------------------
    const feedback = new ApiFeedback(this, 'Feedback', {
      config,
      routes: this.routes,
      mainTable,
      auditTable,
      documents: documentsBucket,
      userContentKey: props.data.foundation.userContentKey,
      userPool: props.auth.userPool,
    });
    this.feedbackFunction = feedback.function;

    // --- api-rules + rules-staleness-job (009): 9 routes, the CD-1 schedule behind a flag --------------
    const rules = new Rules(this, 'Rules', {
      config,
      routes: this.routes,
      mainTable,
      auditTable,
      userPool: props.auth.userPool,
    });
    this.rulesFunction = rules.function;
    this.rulesJob = rules.job;
    // RouteSettings name the throttled public route by key only: order the stage after the rules routes.
    for (const route of rules.routes) this.httpApi.defaultStage?.node.addDependency(route);

    // --- api-travel + trip-reevaluator (010): 9 routes, the CD-1 stream mapping behind a flag -------------
    const travel = new Travel(this, 'Travel', { config, routes: this.routes, mainTable });
    this.travelFunction = travel.function;
    this.tripReevaluator = travel.reevaluator;
    this.tripFailedQueue = travel.failedQueue;

    // --- api-reports (011, CD-2): 1 JWT route, one function ----------------------------------------------
    const reports = new Reports(this, 'Reports', { config, routes: this.routes, mainTable });
    this.reportsFunction = reports.function;
    // RouteSettings name the throttled summary route by key only (S-1): order the stage after it, or
    // CloudFormation updates the stage before the route exists (dev deploy of 6f1a6ba failed this way).
    for (const route of reports.routes) this.httpApi.defaultStage?.node.addDependency(route);

    // --- metrics-aggregator (011, CD-1): stream mapping behind a flag, failure queue without consumer ----
    const metrics = new Metrics(this, 'Metrics', { config, mainTable });
    this.metricsAggregator = metrics.aggregator;

    // --- Alias record (domain mode) ----------------------------------------------------------
    if (this.domainName && zone && apiHost) {
      new ARecord(this, 'ApiAliasRecord', {
        zone,
        recordName: apiHost,
        target: RecordTarget.fromAlias(
          new ApiGatewayv2DomainProperties(
            this.domainName.regionalDomainName,
            this.domainName.regionalHostedZoneId,
          ),
        ),
      });
    }

    // --- Outputs -----------------------------------------------------------------------------
    // `httpApi.url` ends with a slash. In domain mode the web CSP only allows `https://<apiHost>`
    // (Web stack), so ApiUrl is the custom domain; the execute-api URL stays in ApiExecuteUrl.
    this.apiUrl = this.domainName && apiHost ? `https://${apiHost}/` : (this.httpApi.url ?? '');
    new CfnOutput(this, 'ApiUrl', {
      value: this.apiUrl,
      description:
        'Base URL of the HTTP API, with a trailing slash (web runtime config, smoke test).',
    });
    new CfnOutput(this, 'RecordsApiFunctionName', {
      value: this.recordsFunction.fn.functionName,
      description: 'Name of the api-records Lambda function (smoke test, runbooks).',
    });
    new CfnOutput(this, 'DocumentsApiFunctionName', {
      value: this.documentsFunction.fn.functionName,
      description: 'Name of the api-documents Lambda function (smoke test, runbooks).',
    });
    new CfnOutput(this, 'ContactsApiFunctionName', {
      value: this.contactsFunction.fn.functionName,
      description: 'Name of the api-contacts Lambda function (smoke test, runbooks).',
    });
    new CfnOutput(this, 'ImportsApiFunctionName', {
      value: this.importsFunction.fn.functionName,
      description: 'Name of the api-imports Lambda function (smoke test, runbooks).',
    });
    new CfnOutput(this, 'ApiExecuteUrl', {
      value: this.httpApi.url ?? '',
      description: 'execute-api URL of the HTTP API (stays enabled in domain mode).',
    });
  }
}
