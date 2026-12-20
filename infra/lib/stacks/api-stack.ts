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
import { CfnOutput, Duration, Stack } from 'aws-cdk-lib';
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
] as const;

/** Cognito admin actions of `identity-signup-replay` (pool ARN only; `SignUp` is unauthenticated, D19). */
export const REPLAY_COGNITO_ACTIONS = [
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminDeleteUser',
] as const;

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
    new CfnOutput(this, 'ApiExecuteUrl', {
      value: this.httpApi.url ?? '',
      description: 'execute-api URL of the HTTP API (stays enabled in domain mode).',
    });
  }
}
