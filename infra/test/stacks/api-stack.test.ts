// Api stack assertions (T050): HTTP API, JWT authorizer, routes, throttling, access logs, CORS,
// platform function, domain mode resources, outputs. [PLT-04] [PLT-09] [PFR-013] [PFR-014]
// [NFR-005] [NFR-009]
import { readFileSync } from 'node:fs';
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_LOG_FORMAT,
  AUTH_PUBLIC_THROTTLE,
  IDENTITY_COGNITO_ACTIONS,
  RESEND_CODE_ROUTE_KEY,
  SIGN_UP_ROUTE_KEY,
  HEALTH_ROUTE_KEY,
  HEALTH_THROTTLE,
  ACCOUNT_ROUTES,
  ADMIN_ROUTES,
  ACCOUNT_COGNITO_ACTIONS,
  ADMIN_COGNITO_ACTIONS,
  ADMIN_LEADING_KEYS,
  ADMIN_THROTTLE,
  ACCOUNT_SENSITIVE_THROTTLE,
  PETS_ROUTES,
  PETS_TABLE_ACTIONS,
  CONTACTS_ROUTES,
  CONTACTS_TABLE_ACTIONS,
  DOCUMENTS_ROUTES,
  DOCUMENTS_TABLE_ACTIONS,
  DOCUMENT_UPLOAD_ROUTE_KEY,
  DOCUMENT_UPLOAD_THROTTLE,
  RECORDS_ROUTES,
  RECORDS_TABLE_ACTIONS,
  REMINDERS_ROUTES,
  REMINDERS_TABLE_ACTIONS,
  UNSUBSCRIBE_ROUTE_KEY,
  UNSUBSCRIBE_THROTTLE,
  PET_PHOTO_UPLOAD_ROUTE_KEY,
  PET_PHOTO_UPLOAD_THROTTLE,
} from '../../lib/stacks/api-stack.ts';
import { FEEDBACK_ROUTES } from '../../lib/constructs/feedback.ts';
import { IMPORTS_ROUTES } from '../../lib/constructs/imports.ts';
import { PUBLIC_RULES_ROUTE_KEY, RULES_ROUTES } from '../../lib/constructs/rules.ts';
import { REPORTS_ROUTE_KEY } from '../../lib/constructs/reports.ts';
import { TRAVEL_ROUTES } from '../../lib/constructs/travel.ts';
import { synth, TEST_DOMAIN } from '../helpers/synth.ts';

type Env = 'dev' | 'prod';
type Json = Record<string, unknown>;

function only(template: Template, type: string): Json {
  const found = template.findResources(type);
  const keys = Object.keys(found);
  expect(keys).toHaveLength(1);
  return found[keys[0]!] as Json;
}

function props(template: Template, type: string): Json {
  return only(template, type).Properties as Json;
}

function outputValue(template: Template, id: string): unknown {
  const outputs = template.findOutputs(id);
  const keys = Object.keys(outputs);
  expect(keys).toHaveLength(1);
  return (outputs[keys[0]!] as { Value: unknown }).Value;
}

/** Last literal string of an `Fn::Join` value. */
function lastPart(value: unknown): string {
  const parts = (value as { 'Fn::Join': [string, unknown[]] })['Fn::Join'][1];
  const last = parts[parts.length - 1];
  return typeof last === 'string' ? last : '';
}

const THROTTLE = { dev: { rate: 10, burst: 20 }, prod: { rate: 50, burst: 100 } } as const;

function commonSuite(template: Template, env: Env): void {
  it('[PFR-013] names the API truffe-pet-health-<env>-api (HTTP)', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      Name: `truffe-pet-health-${env}-api`,
      ProtocolType: 'HTTP',
    });
  });

  it('[PFR-013] [NFR-009] has a JWT authorizer with the user pool issuer and the web client audience', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      AuthorizerType: 'JWT',
      IdentitySource: ['$request.header.Authorization'],
    });
    const jwt = props(template, 'AWS::ApiGatewayV2::Authorizer').JwtConfiguration as {
      Issuer: unknown;
      Audience: unknown[];
    };
    // Issuer = the Cognito pool of this region; audience = exactly one value (the web client id,
    // a cross-stack reference to the Auth stack).
    expect(JSON.stringify(jwt.Issuer)).toContain('https://cognito-idp.eu-west-1.amazonaws.com/');
    expect(jwt.Audience).toHaveLength(1);
    expect(JSON.stringify(jwt.Audience)).not.toBe('[""]');
  });

  it('[PFR-013] [NFR-009] GET /v1/health is public, whoami and every other route use the JWT authorizer', () => {
    const routes = template.findResources('AWS::ApiGatewayV2::Route');
    const entries = Object.values(routes).map((r) => r.Properties as Json);
    expect(entries.map((r) => r.RouteKey).sort()).toEqual(
      [
        'GET /v1/health',
        'GET /v1/platform/whoami',
        'POST /v1/auth/sign-up',
        'POST /v1/auth/resend-code',
        'GET /v1/me/session',
        'PUT /v1/me/language',
        'POST /v1/me/password',
        'POST /v1/me/sign-out-all',
        'POST /v1/me/mfa/setup',
        'POST /v1/me/mfa/enable',
        'POST /v1/me/mfa/disable',
        'POST /v1/me/consents',
        ...ACCOUNT_ROUTES.map((r) => r.method + ' ' + r.path),
        ...ADMIN_ROUTES.map((r) => r.method + ' ' + r.path),
        ...PETS_ROUTES.map((r) => r.method + ' ' + r.path),
        ...REMINDERS_ROUTES.map((r) => r.method + ' ' + r.path),
        'GET /v1/dashboard',
        ...RECORDS_ROUTES.map((r) => r.method + ' ' + r.path),
        ...DOCUMENTS_ROUTES.map((r) => r.method + ' ' + r.path),
        ...CONTACTS_ROUTES.map((r) => r.method + ' ' + r.path),
        ...IMPORTS_ROUTES.map((r) => r.method + ' ' + r.path),
        ...FEEDBACK_ROUTES.map((r) => r.method + ' ' + r.path),
        ...RULES_ROUTES.map((r) => r.method + ' ' + r.path),
        ...TRAVEL_ROUTES.map((r) => r.method + ' ' + r.path),
        REPORTS_ROUTE_KEY, // 011 (api-reports)
      ].sort(),
    );
    const publicKeys = [
      HEALTH_ROUTE_KEY,
      SIGN_UP_ROUTE_KEY,
      RESEND_CODE_ROUTE_KEY,
      UNSUBSCRIBE_ROUTE_KEY,
      PUBLIC_RULES_ROUTE_KEY,
    ];
    expect(entries.filter((r) => r.AuthorizationType === 'NONE')).toHaveLength(5);
    for (const route of entries) {
      if (publicKeys.includes(route.RouteKey as string)) {
        expect(route.AuthorizationType).toBe('NONE');
        expect(route.AuthorizerId).toBeUndefined();
      } else {
        expect(route.AuthorizationType).toBe('JWT');
        expect(route.AuthorizerId).toBeDefined();
      }
    }
  });

  it('[PFR-013] [NFR-005] throttles the default stage per env and the health route at 5/10', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AutoDeploy: true,
      DefaultRouteSettings: {
        ThrottlingRateLimit: THROTTLE[env].rate,
        ThrottlingBurstLimit: THROTTLE[env].burst,
      },
      RouteSettings: {
        [HEALTH_ROUTE_KEY]: {
          ThrottlingRateLimit: HEALTH_THROTTLE.rateLimit,
          ThrottlingBurstLimit: HEALTH_THROTTLE.burstLimit,
        },
        [SIGN_UP_ROUTE_KEY]: {
          ThrottlingRateLimit: 2,
          ThrottlingBurstLimit: 5,
        },
        [RESEND_CODE_ROUTE_KEY]: {
          ThrottlingRateLimit: 2,
          ThrottlingBurstLimit: 5,
        },
      },
    });
    expect(AUTH_PUBLIC_THROTTLE).toEqual({ rateLimit: 2, burstLimit: 5 });
    expect(HEALTH_THROTTLE).toEqual({ rateLimit: 5, burstLimit: 10 });
  });

  it('[PFR-013] the stage depends on the health route named in its RouteSettings', () => {
    const routes = template.findResources('AWS::ApiGatewayV2::Route', {
      Properties: { RouteKey: HEALTH_ROUTE_KEY },
    });
    const routeIds = Object.keys(routes);
    expect(routeIds).toHaveLength(1);
    const stage = only(template, 'AWS::ApiGatewayV2::Stage');
    expect(stage.DependsOn as string[]).toEqual(expect.arrayContaining(routeIds));
  });

  it('[PFR-013] [NFR-011] the stage depends on every route named in its RouteSettings', () => {
    const stage = only(template, 'AWS::ApiGatewayV2::Stage');
    const settings = (stage.Properties as Record<string, unknown>).RouteSettings as
      Record<string, unknown> | undefined;
    const keys = Object.keys(settings ?? {});
    expect(keys.length).toBeGreaterThan(0);
    const missing = keys.filter((key) => {
      const ids = Object.keys(
        template.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: key } }),
      );
      return ids.length !== 1 || !(stage.DependsOn as string[]).includes(ids[0]!);
    });
    expect(missing).toEqual([]);
  });

  it('[PFR-013] the stage depends on the two public auth routes named in its RouteSettings', () => {
    const stage = only(template, 'AWS::ApiGatewayV2::Stage');
    for (const key of [SIGN_UP_ROUTE_KEY, RESEND_CODE_ROUTE_KEY]) {
      const ids = Object.keys(
        template.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: key } }),
      );
      expect(ids).toHaveLength(1);
      expect(stage.DependsOn as string[]).toEqual(expect.arrayContaining(ids));
    }
  });

  it('[FR-001] [NFR-015] api-identity: arm64, 512 MB / 10 s, env and 30-day log group', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `truffe-pet-health-${env}-api-identity`,
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          APP_ENV: env,
          MAIN_TABLE_NAME: Match.anyValue(),
          AUDIT_TABLE_NAME: Match.anyValue(),
          USER_POOL_ID: Match.anyValue(),
          WEB_CLIENT_ID: Match.anyValue(),
          SERVER_CLIENT_ID: Match.anyValue(),
          MESSAGING_FROM_EMAIL_PARAM: `/truffe-pet-health/${env}/messaging/from-email`,
          MESSAGING_CONFIGURATION_SET_PARAM: `/truffe-pet-health/${env}/messaging/configuration-set-name`,
        }),
      },
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/truffe-pet-health-${env}-api-identity`,
      RetentionInDays: 30,
    });
  });

  it('[NFR-015] api-identity grants: Cognito admin actions on the pool ARN only, no wildcard resource', () => {
    const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter(
      (p) =>
        JSON.stringify(p).includes('api-identity') ||
        JSON.stringify(p).includes('IdentityFunction'),
    );
    expect(policies.length).toBeGreaterThan(0);
    const statements = policies.flatMap(
      (p) =>
        ((p.Properties as Json).PolicyDocument as { Statement: Json[] }).Statement as {
          Action: string | string[];
          Resource: unknown;
        }[],
    );
    const cognito = statements.filter((s) =>
      [s.Action].flat().some((a) => a.startsWith('cognito-idp:')),
    );
    expect(cognito).toHaveLength(1);
    expect([cognito[0]!.Action].flat().sort()).toEqual([...IDENTITY_COGNITO_ACTIONS].sort());
    expect(JSON.stringify(cognito[0]!.Resource)).not.toBe('"*"');
    expect(JSON.stringify(cognito[0]!.Resource)).toContain('UserPool');
    const actions = statements.flatMap((s) => [s.Action].flat());
    expect(actions).toEqual(expect.arrayContaining(['dynamodb:Query', 'dynamodb:PutItem']));
    expect(actions).toContain('dynamodb:DeleteItem'); // lockout key clear after re-auth
    expect(actions).toContain('ssm:GetParameter');
    expect(actions).toContain('ssm:GetParameters');
    for (const s of statements) {
      if ([s.Action].flat().some((a) => a.startsWith('xray:'))) continue;
      expect(s.Resource).not.toBe('*');
    }
  });

  it('[FR-005] [NFR-009] identity-signup-replay: arm64, Node 22, 256 MB / 10 s, env, 30-day log group, boundary', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `truffe-pet-health-${env}-identity-signup-replay`,
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          USER_POOL_ID: Match.anyValue(),
          WEB_CLIENT_ID: Match.anyValue(),
          MAIN_TABLE_NAME: Match.anyValue(),
        }),
      },
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/truffe-pet-health-${env}-identity-signup-replay`,
      RetentionInDays: 30,
    });
    const roles = Object.values(template.findResources('AWS::IAM::Role')).filter((r) =>
      JSON.stringify(r).includes('lambda.amazonaws.com'),
    );
    for (const r of roles) {
      expect((r.Properties as Json).PermissionsBoundary, 'boundary').toBeDefined();
    }
  });

  it('[FR-005] [NFR-009] replay async config: 0 retries, 60 s max age, no destination', () => {
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      MaximumRetryAttempts: 0,
      MaximumEventAgeInSeconds: 60,
    });
    // The 010 trip-reevaluator config (retry 2, 6 h, queue destination) is asserted in travel.test.ts.
    const cfgs = Object.values(template.findResources('AWS::Lambda::EventInvokeConfig')).filter(
      (c) => (c.Properties as Json).MaximumRetryAttempts === 0,
    );
    expect(cfgs).toHaveLength(1);
    expect((cfgs[0]!.Properties as Json).DestinationConfig).toBeUndefined();
  });

  it('[FR-005] [NFR-009] invoke on the replay function only for api-identity; AdminDeleteUser only on the replay role', () => {
    const policies = Object.values(template.findResources('AWS::IAM::Policy'));
    const statementsOf = (p: Json): { Action: string | string[]; Resource: unknown }[] =>
      ((p.Properties as Json).PolicyDocument as { Statement: Json[] }).Statement as {
        Action: string | string[];
        Resource: unknown;
      }[];
    const withAction = (a: string) =>
      policies.filter((p) => statementsOf(p).some((s) => [s.Action].flat().includes(a)));
    // api-identity (replay), api-account (export worker, 002) and api-pets (doc-processor, 003).
    const invoke = withAction('lambda:InvokeFunction').filter((p) =>
      JSON.stringify(p).includes('IdentityFunction'),
    );
    expect(invoke).toHaveLength(1);
    // + api-pets (doc-processor crop, 003) + api-imports (import-worker and doc-processor, 007).
    // + the Scheduler role of rules-staleness-job (009, CD-1).
    // + the trip-reevaluator self-invoke (010, SelfInvoke statement, travel.test.ts).
    expect(withAction('lambda:InvokeFunction')).toHaveLength(6);
    expect(JSON.stringify(invoke[0])).toContain('IdentityFunction');
    const stmt = statementsOf(invoke[0]!).find((s) =>
      [s.Action].flat().includes('lambda:InvokeFunction'),
    )!;
    expect(JSON.stringify(stmt.Resource)).toContain('SignupReplayFunction');
    expect(JSON.stringify(stmt.Resource)).not.toContain('IdentityFunction');
    const del = withAction('cognito-idp:AdminDeleteUser');
    expect(del).toHaveLength(1);
    expect(JSON.stringify(del[0])).toContain('SignupReplayFunction');
    expect(JSON.stringify(del[0])).not.toContain('IdentityFunction');
    expect(IDENTITY_COGNITO_ACTIONS).not.toContain('cognito-idp:AdminDeleteUser');
    expect(withAction('cognito-idp:AdminGetUser')).toHaveLength(6); // replay, identity, account, admin, feedback (008 staff guard), rules (009 staff guard)
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `truffe-pet-health-${env}-api-identity`,
      Environment: {
        Variables: Match.objectLike({ SIGNUP_REPLAY_FUNCTION_NAME: Match.anyValue() }),
      },
    });
  });

  /** Statements of the IAM policies whose logical id mentions  (AccountFunction, AdminFunction). */
  function statementsOfFunction(fn: string): {
    Effect: string;
    Action: string | string[];
    Resource: unknown;
    Condition?: Record<string, Record<string, unknown>>;
  }[] {
    return Object.values(template.findResources('AWS::IAM::Policy'))
      .filter((p) => JSON.stringify(p).includes(fn))
      .flatMap((p) => ((p.Properties as Json).PolicyDocument as { Statement: never[] }).Statement);
  }

  it('[US-007] [US-065] [FR-190] 002: 22 new routes, every one on the JWT authorizer (none public)', () => {
    expect(ACCOUNT_ROUTES).toHaveLength(10);
    expect(ADMIN_ROUTES).toHaveLength(15); // 12 of 002 + GET/PUT /v1/admin/ai-config (008) + GET /v1/admin/metrics (011)
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    for (const { method, path } of [...ACCOUNT_ROUTES, ...ADMIN_ROUTES]) {
      const found = routes.filter((r) => r.RouteKey === method + ' ' + path);
      expect(found).toHaveLength(1);
      expect(found[0]!.AuthorizationType).toBe('JWT');
      expect(found[0]!.AuthorizerId).toBeDefined();
    }
  });

  it('[NFR-011] 002 route throttles: admin 2/10, deletion and email change 2/5', () => {
    const stage = props(template, 'AWS::ApiGatewayV2::Stage');
    const settings = stage.RouteSettings as Record<string, Json>;
    for (const { method, path } of ADMIN_ROUTES) {
      expect(settings[method + ' ' + path]).toEqual({
        ThrottlingRateLimit: ADMIN_THROTTLE.rateLimit,
        ThrottlingBurstLimit: ADMIN_THROTTLE.burstLimit,
      });
    }
    for (const key of ['POST /v1/me/deletion', 'POST /v1/me/email-change']) {
      expect(settings[key]).toEqual({
        ThrottlingRateLimit: ACCOUNT_SENSITIVE_THROTTLE.rateLimit,
        ThrottlingBurstLimit: ACCOUNT_SENSITIVE_THROTTLE.burstLimit,
      });
    }
  });

  it('[US-020] [US-021] [US-022] [US-023] [NFR-010] api-pets routes equal the 003 contract, every one on the JWT authorizer', () => {
    const contract = readFileSync(
      new URL('../../../specs/003-pet-profiles-weight/contracts/openapi.yaml', import.meta.url),
      'utf8',
    );
    const expected: string[] = [];
    let path = '';
    for (const line of contract.split(/\r?\n/)) {
      const p = /^ {2}(\/v1\/[^:]+):\s*$/.exec(line);
      if (p) path = p[1]!;
      const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
      if (m && path !== '') expected.push(m[1]!.toUpperCase() + ' ' + path);
    }
    const actual = PETS_ROUTES.map((r) => r.method + ' ' + r.path);
    expect(actual).toHaveLength(19);
    expect([...actual].sort()).toEqual([...expected].sort());
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    for (const key of actual) {
      const found = routes.filter((r) => r.RouteKey === key);
      expect(found).toHaveLength(1);
      expect(found[0]!.AuthorizationType).toBe('JWT');
      expect(found[0]!.AuthorizerId).toBeDefined();
    }
  });

  it('[NFR-011] photo upload route throttled 2/5, no other pets route has its own throttle', () => {
    const settings = props(template, 'AWS::ApiGatewayV2::Stage').RouteSettings as Record<
      string,
      Json
    >;
    expect(settings[PET_PHOTO_UPLOAD_ROUTE_KEY]).toEqual({
      ThrottlingRateLimit: PET_PHOTO_UPLOAD_THROTTLE.rateLimit,
      ThrottlingBurstLimit: PET_PHOTO_UPLOAD_THROTTLE.burstLimit,
    });
    // 011 S-1: the summary PDF route has its own throttle too (reports.routeThrottle).
    expect(
      Object.keys(settings)
        .filter((k) => k.includes('/v1/pets'))
        .sort(),
    ).toEqual([PET_PHOTO_UPLOAD_ROUTE_KEY, 'POST /v1/pets/{petId}/summary'].sort());
  });

  it('[NFR-001] [NFR-009] [NFR-013] api-pets: 512 MB / 10 s, arm64, env of the pets code', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'truffe-pet-health-' + env + '-api-pets',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          MAIN_TABLE_NAME: Match.anyValue(),
          AUDIT_TABLE_NAME: Match.anyValue(),
          DOCUMENTS_BUCKET: Match.anyValue(),
          DOC_PROCESSOR_FUNCTION_NAME: 'truffe-pet-health-' + env + '-doc-processor',
          PET_PURGE_STATE_MACHINE_ARN: Match.anyValue(),
          APP_ENV: env,
          POWERTOOLS_SERVICE_NAME: 'api-pets',
        }),
      },
    });
  });

  it('[NFR-013] api-pets grants exact: table + GSI1/LSI1, S3 prefixes, KMS via S3, invoke doc-processor, StartExecution pet-purge, cursor key; no Scan, no audit update/delete', () => {
    const statements = statementsOfFunction('PetsFunction');
    const json = JSON.stringify(statements);
    const byAction = (action: string): typeof statements =>
      statements.filter((st) => [st.Action].flat().includes(action));
    const resourcesOf = (action: string): string =>
      JSON.stringify(byAction(action).map((st) => st.Resource));

    expect(byAction('dynamodb:GetItem')).toHaveLength(1);
    const main = byAction('dynamodb:GetItem')[0]!;
    expect([main.Action].flat().sort()).toEqual([...PETS_TABLE_ACTIONS].sort());
    expect((main.Resource as unknown[]).length).toBe(3);
    const mainJson = JSON.stringify(main.Resource);
    expect(mainJson).toContain('/index/GSI1');
    expect(mainJson).toContain('/index/LSI1');
    expect(mainJson).not.toContain('/index/*');
    expect(mainJson).not.toContain('GSI2');

    // Audit table: PutItem only.
    const putStatements = byAction('dynamodb:PutItem');
    expect(putStatements).toHaveLength(2);
    const auditOnly = putStatements.filter((st) => [st.Action].flat().length === 1);
    expect(auditOnly).toHaveLength(1);
    expect([auditOnly[0]!.Action].flat()).toEqual(['dynamodb:PutItem']);
    expect(byAction('dynamodb:UpdateItem')).toHaveLength(1);
    expect(byAction('dynamodb:DeleteItem')).toHaveLength(1);

    expect(json).not.toMatch(/dynamodb:Scan|dynamodb:PartiQL|dynamodb:\*/);
    expect(resourcesOf('s3:PutObject')).toContain('uploads/*/photos/*');
    expect(resourcesOf('s3:PutObject')).not.toContain('/vault/');
    expect(byAction('s3:PutObject')).toHaveLength(1);
    expect(resourcesOf('s3:GetObject')).toContain('/photos/*');
    expect(resourcesOf('s3:DeleteObject')).toContain('/photos/*');
    expect(json).not.toContain('s3:ListBucket');
    // The only wildcard resource is the X-Ray statement (the service accepts no resource).
    expect(
      statements
        .filter((st) => st.Resource === '*')
        .flatMap((st) => [st.Action].flat())
        .every((a) => a.startsWith('xray:')),
    ).toBe(true);
    for (const st of byAction('kms:Decrypt')) {
      expect(st.Condition).toEqual({
        StringEquals: { 'kms:ViaService': 's3.eu-west-1.amazonaws.com' },
      });
    }
    expect(byAction('kms:GenerateDataKey')).toHaveLength(1);
    expect(resourcesOf('lambda:InvokeFunction')).toContain('doc-processor');
    expect(resourcesOf('states:StartExecution')).toContain('pet-purge');
    expect(byAction('states:DescribeExecution')).toHaveLength(0);
    expect(resourcesOf('ssm:GetParameter')).toContain('cursor-hmac-key');
    // The rate-limit subject hash derives its subkey from email-hmac-key: without it the limiter
    // fails open (T043 finding on dev) [NFR-011].
    expect(resourcesOf('ssm:GetParameter')).toContain('email-hmac-key');
  });

  it('[NFR-013] [NFR-009] every route of the app is on the JWT authorizer except the 5 public ones (004 adds the unsubscribe, 009 the public rules page)', () => {
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    expect(routes.filter((r) => r.AuthorizationType === 'NONE')).toHaveLength(5);
  });

  it('[NFR-013] api-account and api-admin: arm64, Node 22, env, Cognito actions, never AdminDeleteUser', () => {
    for (const name of ['api-account', 'api-admin']) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: 'truffe-pet-health-' + env + '-' + name,
        Runtime: 'nodejs22.x',
        Architectures: ['arm64'],
        Environment: {
          Variables: Match.objectLike({
            MAIN_TABLE_NAME: Match.anyValue(),
            AUDIT_TABLE_NAME: Match.anyValue(),
            USER_POOL_ID: Match.anyValue(),
            ACCOUNT_PURGE_STATE_MACHINE_ARN: Match.anyValue(),
          }),
        },
      });
    }
    const cognitoOf = (fn: string): string[] =>
      statementsOfFunction(fn)
        .flatMap((s) => [s.Action].flat())
        .filter((a) => a.startsWith('cognito-idp:'))
        .sort();
    expect(cognitoOf('AccountFunction')).toEqual([...ACCOUNT_COGNITO_ACTIONS].sort());
    expect(cognitoOf('AdminFunction')).toEqual([...ADMIN_COGNITO_ACTIONS].sort());
    expect(cognitoOf('AccountFunction')).not.toContain('cognito-idp:AdminDeleteUser');
    expect(cognitoOf('AdminFunction')).not.toContain('cognito-idp:AdminDeleteUser');
  });

  it('[FR-191] [FR-194] api-admin main table: own statement, table ARN only, LeadingKeys allow-list plus Null guard; audit separate and unconditioned; no S3/KMS', () => {
    const statements = statementsOfFunction('AdminFunction');
    const ddb = statements.filter((s) => [s.Action].flat().some((a) => a.startsWith('dynamodb:')));
    const conditioned = ddb.filter((s) => s.Condition !== undefined);
    // Write statement + the 011 read-only statement (AISPEND#*, METRICS#*; asserted in reports.test.ts).
    expect(conditioned).toHaveLength(2);
    const main = conditioned.find((s) => (s as { Sid?: string }).Sid === undefined)!;
    expect(main.Condition).toEqual({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': [...ADMIN_LEADING_KEYS] },
      Null: { 'dynamodb:LeadingKeys': 'false' },
    });
    const mainResource = JSON.stringify(main.Resource);
    expect(mainResource).not.toContain('index');
    expect(mainResource).not.toContain('audit');
    expect(main.Resource).toEqual(expect.anything());
    const unconditioned = ddb.filter((s) => s.Condition === undefined);
    expect(unconditioned).toHaveLength(1);
    expect([unconditioned[0]!.Action].flat().sort()).toEqual([
      'dynamodb:PutItem',
      'dynamodb:Query',
    ]);
    const auditResources = unconditioned[0]!.Resource as unknown[];
    expect(auditResources).toHaveLength(3);
    expect(JSON.stringify(auditResources)).not.toContain('MainTable');
    const all = statements.flatMap((s) => [s.Action].flat());
    expect(all.some((a) => a.startsWith('s3:') || a.startsWith('kms:'))).toBe(false);
  });

  it('[FR-191] review m10: no states:DescribeExecution on api-account/api-admin, no SYS# for admin, kms:Decrypt via S3 only', () => {
    for (const fn of ['AccountFunction', 'AdminFunction']) {
      const actions = statementsOfFunction(fn).flatMap((s) => [s.Action].flat());
      expect(actions).not.toContain('states:DescribeExecution');
    }
    expect(ADMIN_LEADING_KEYS).not.toContain('SYS#*'); // DM-8: no api-admin code reads SYS#*
    // 011 (FU8-04): AISPEND#* moved to the read-only statement; no IMPORT#*, PET#*, IDEMP#*, METRICS#* in the write list.
    expect([...ADMIN_LEADING_KEYS]).toEqual(['USER#*', 'DELETION#*', 'RATE#*', 'CONFIG#*']);
    const decrypt = statementsOfFunction('AccountFunction').find((s) =>
      [s.Action].flat().includes('kms:Decrypt'),
    );
    expect(decrypt?.Condition).toEqual({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment -- asymmetric matcher
      StringEquals: { 'kms:ViaService': expect.stringMatching(/^s3\..+\.amazonaws\.com$/) },
    });
  });

  it('[FR-194] audit table is append-only for api-account and api-admin (no Update/Delete/BatchWrite on it)', () => {
    for (const fn of ['AccountFunction', 'AdminFunction']) {
      for (const s of statementsOfFunction(fn)) {
        if (!JSON.stringify(s.Resource).includes('AuditTable')) continue;
        const actions = [s.Action].flat();
        expect(actions.some((a) => /Update|Delete|BatchWrite/.test(a))).toBe(false);
      }
    }
  });

  it('[FR-001] api-platform gets MAIN_TABLE_NAME and dynamodb:GetItem (session guard)', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `truffe-pet-health-${env}-api-platform`,
      Environment: { Variables: Match.objectLike({ MAIN_TABLE_NAME: Match.anyValue() }) },
    });
    const found = Object.values(template.findResources('AWS::IAM::Policy')).filter((p) =>
      JSON.stringify(p).includes('PlatformFunction'),
    );
    expect(JSON.stringify(found)).toContain('dynamodb:GetItem');
  });

  it('[PFR-013] [NFR-009] writes JSON access logs to a 30-day log group, without IP or user agent', () => {
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/truffe-pet-health/${env}/api-access`,
      RetentionInDays: 30,
    });
    const stage = props(template, 'AWS::ApiGatewayV2::Stage');
    const settings = stage.AccessLogSettings as { Format: string; DestinationArn: unknown };
    expect(settings.DestinationArn).toBeDefined();
    const format = JSON.parse(settings.Format) as Record<string, string>;
    expect(Object.keys(format).sort()).toEqual(
      [
        'integrationErrorMessage',
        'integrationLatency',
        'requestId',
        'requestTime',
        'responseLatency',
        'responseLength',
        'routeKey',
        'status',
      ].sort(),
    );
    expect(format).toEqual(ACCESS_LOG_FORMAT);
    const text = settings.Format.toLowerCase();
    expect(text).not.toContain('sourceip');
    expect(text).not.toContain('useragent');
    expect(text).not.toContain('identity');
  });

  it('[PFR-013] [NFR-009] allows explicit CORS headers and exposes etag and x-correlation-id', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowHeaders: [
          'authorization',
          'content-type',
          'idempotency-key',
          'if-match',
          'x-correlation-id',
        ],
        ExposeHeaders: ['etag', 'x-correlation-id'],
      }),
    });
    const cors = props(template, 'AWS::ApiGatewayV2::Api').CorsConfiguration as Json;
    expect(cors.AllowOrigins).not.toContain('*');
  });

  it('[PFR-014] [PLT-04] runs api-platform on Node 22, arm64, traced, 30-day log group, Powertools env', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `truffe-pet-health-${env}-api-platform`,
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          APP_ENV: env,
          POWERTOOLS_SERVICE_NAME: 'api-platform',
          POWERTOOLS_METRICS_NAMESPACE: `Truffe/${env}/Platform`,
        }),
      },
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/truffe-pet-health-${env}-api-platform`,
      RetentionInDays: 30,
    });
  });

  it('[PFR-013] [NFR-009] every JWT route references the single authorizer by logical id', () => {
    const authorizerId = Object.keys(template.findResources('AWS::ApiGatewayV2::Authorizer'))[0];
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    const publicKeys = [
      HEALTH_ROUTE_KEY,
      SIGN_UP_ROUTE_KEY,
      RESEND_CODE_ROUTE_KEY,
      UNSUBSCRIBE_ROUTE_KEY,
      PUBLIC_RULES_ROUTE_KEY,
    ];
    const secured = routes.filter((r) => !publicKeys.includes(r.RouteKey as string));
    expect(secured.length).toBeGreaterThan(0);
    for (const route of secured) {
      expect(route.AuthorizerId).toEqual({ Ref: authorizerId });
    }
  });

  it('[PFR-013] [NFR-009] access log destination is the access log group of this API', () => {
    const groupId = Object.keys(
      template.findResources('AWS::Logs::LogGroup', {
        Properties: { LogGroupName: `/truffe-pet-health/${env}/api-access` },
      }),
    )[0];
    expect(groupId).toBeDefined();
    const stage = props(template, 'AWS::ApiGatewayV2::Stage');
    const settings = stage.AccessLogSettings as { DestinationArn: unknown };
    expect(settings.DestinationArn).toEqual({ 'Fn::GetAtt': [groupId, 'Arn'] });
  });

  it('[PFR-013] outputs ApiUrl ending with a slash', () => {
    const value = outputValue(template, 'ApiUrl');
    const last = typeof value === 'string' ? value : lastPart(value);
    expect(last.endsWith('/')).toBe(true);
  });

  it('[FR-083] [FR-103] [NFR-010] api-reminders routes equal the 004 contract (paths under the /v1 server), 18 JWT + the public unsubscribe', () => {
    const contract = readFileSync(
      new URL(
        '../../../specs/004-reminders-calendar-email/contracts/openapi.yaml',
        import.meta.url,
      ),
      'utf8',
    );
    // 004 paths are relative to the `/v1` server; /me/* belong to 001/002 (api-identity, api-account).
    const expected: string[] = [];
    let path = '';
    for (const line of contract.split(/\r?\n/)) {
      const p = /^ {2}(\/[^:]+):\s*$/.exec(line);
      if (p) path = p[1]!;
      const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
      if (m && path !== '' && !path.startsWith('/me/')) {
        expected.push(m[1]!.toUpperCase() + ' /v1' + path);
      }
    }
    const actual = REMINDERS_ROUTES.map((r) => r.method + ' ' + r.path);
    expect([...actual].sort()).toEqual([...expected].sort());
    expect(actual).toHaveLength(19);
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    for (const key of actual) {
      const found = routes.filter((r) => r.RouteKey === key);
      expect(found).toHaveLength(1);
      if (key === UNSUBSCRIBE_ROUTE_KEY) {
        expect(found[0]!.AuthorizationType).toBe('NONE');
        expect(found[0]!.AuthorizerId).toBeUndefined();
      } else {
        expect(found[0]!.AuthorizationType).toBe('JWT');
        expect(found[0]!.AuthorizerId).toBeDefined();
      }
    }
  });

  it('[NFR-011] POST /v1/email/unsubscribe is throttled 1/5; no other 004 route has its own throttle', () => {
    const settings = props(template, 'AWS::ApiGatewayV2::Stage').RouteSettings as Record<
      string,
      Json
    >;
    expect(settings[UNSUBSCRIBE_ROUTE_KEY]).toEqual({
      ThrottlingRateLimit: UNSUBSCRIBE_THROTTLE.rateLimit,
      ThrottlingBurstLimit: UNSUBSCRIBE_THROTTLE.burstLimit,
    });
    expect(
      Object.keys(settings).filter((k) =>
        /\/v1\/(calendar|reminders|occurrences|notifications)/.test(k),
      ),
    ).toEqual([]);
  });

  it('[NFR-001] api-reminders: 512 MB / 10 s, arm64, Node 22, X-Ray, env of the reminders code', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'truffe-pet-health-' + env + '-api-reminders',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          MAIN_TABLE_NAME: Match.anyValue(),
          AUDIT_TABLE_NAME: Match.anyValue(),
          APP_ENV: env,
          POWERTOOLS_SERVICE_NAME: 'api-reminders',
        }),
      },
    });
  });

  it('[NFR-013] api-reminders grants exact: table + GSI1 + LSI2 (009 dashboard rabies slots) + LSI1 (010 trip ranges) only, audit PutItem, both HMAC keys; no Scan, no GSI2, no S3, no KMS', () => {
    const statements = statementsOfFunction('RemindersFunction');
    const json = JSON.stringify(statements);
    const byAction = (action: string): typeof statements =>
      statements.filter((st) => [st.Action].flat().includes(action));
    expect(byAction('dynamodb:GetItem')).toHaveLength(1);
    const main = byAction('dynamodb:GetItem')[0]!;
    expect([main.Action].flat().sort()).toEqual([...REMINDERS_TABLE_ACTIONS].sort());
    expect((main.Resource as unknown[]).length).toBe(4);
    const mainJson = JSON.stringify(main.Resource);
    expect(mainJson).toContain('/index/GSI1');
    expect(mainJson).toContain('/index/LSI2');
    expect(mainJson).not.toContain('/index/*');
    expect(mainJson).not.toContain('GSI2');
    expect(mainJson).toContain('/index/LSI1');
    expect(json).not.toMatch(/dynamodb:Scan|dynamodb:PartiQL|dynamodb:\*/);
    const auditOnly = byAction('dynamodb:PutItem').filter((st) => [st.Action].flat().length === 1);
    expect(auditOnly).toHaveLength(1);
    expect(byAction('dynamodb:PutItem')).toHaveLength(2);
    const ssm = JSON.stringify(byAction('ssm:GetParameter').map((st) => st.Resource));
    expect(ssm).toContain('api/cursor-hmac-key');
    expect(ssm).toContain('api/email-hmac-key');
    expect(json).not.toMatch(/s3:|kms:|ses:|cognito-idp:|lambda:InvokeFunction|states:/);
  });

  it('[NFR-001] [NFR-013] 005: GET /v1/dashboard on api-reminders (JWT), 11 api-records routes on the JWT authorizer', () => {
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    expect(RECORDS_ROUTES).toHaveLength(11); // 10 of 005 + the rabies status of 009
    for (const key of [
      'GET /v1/dashboard',
      ...RECORDS_ROUTES.map((r) => r.method + ' ' + r.path),
    ]) {
      const found = routes.filter((r) => r.RouteKey === key);
      expect(found, key).toHaveLength(1);
      expect(found[0]!.AuthorizationType, key).toBe('JWT');
      expect(found[0]!.AuthorizerId, key).toBeDefined();
    }
    // Every route except the 4 public ones (health, sign-up, resend-code, unsubscribe) is on the JWT authorizer.
    for (const r of routes) {
      if (
        [
          HEALTH_ROUTE_KEY,
          SIGN_UP_ROUTE_KEY,
          RESEND_CODE_ROUTE_KEY,
          UNSUBSCRIBE_ROUTE_KEY,
          PUBLIC_RULES_ROUTE_KEY,
        ].includes(r.RouteKey as string)
      )
        continue;
      expect(r.AuthorizationType, String(r.RouteKey)).toBe('JWT');
    }
    template.hasOutput('RecordsApiFunctionName', {});
  });

  it('[NFR-001] api-records: 512 MB / 10 s, arm64, Node 22, X-Ray, MAIN_TABLE_NAME', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'truffe-pet-health-' + env + '-api-records',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          MAIN_TABLE_NAME: Match.anyValue(),
          APP_ENV: env,
          POWERTOOLS_SERVICE_NAME: 'api-records',
        }),
      },
    });
  });

  it('[NFR-013] api-records grants exact: table + LSI1 + LSI2 + GSI1 (R-1/A11), BatchGetItem, both HMAC keys; no Scan, no TransactWriteItems, no audit, no S3/KMS/SES/Cognito; api-reminders gains nothing', () => {
    const statements = statementsOfFunction('RecordsFunction');
    const json = JSON.stringify(statements);
    const byAction = (action: string): typeof statements =>
      statements.filter((st) => [st.Action].flat().includes(action));
    const main = byAction('dynamodb:GetItem');
    expect(main).toHaveLength(1);
    expect([main[0]!.Action].flat().sort()).toEqual([...RECORDS_TABLE_ACTIONS].sort());
    expect([main[0]!.Action].flat()).toContain('dynamodb:BatchGetItem');
    const resources = JSON.stringify(main[0]!.Resource);
    for (const idx of ['/index/GSI1', '/index/LSI1', '/index/LSI2'])
      expect(resources).toContain(idx);
    expect(resources).not.toContain('GSI2');
    expect(resources).not.toContain('/index/*');
    expect((main[0]!.Resource as unknown[]).length).toBe(4);
    // Query applies to the GSI1 ARN through that single statement.
    expect([main[0]!.Action].flat()).toContain('dynamodb:Query');
    expect(byAction('dynamodb:PutItem')).toHaveLength(1);
    const ssm = JSON.stringify(byAction('ssm:GetParameter').map((st) => st.Resource));
    expect(ssm).toContain('api/cursor-hmac-key');
    expect(ssm).toContain('api/email-hmac-key');
    expect(json).not.toMatch(
      /dynamodb:Scan|dynamodb:PartiQL|dynamodb:\*|TransactWriteItems|s3:|kms:|ses:|cognito-idp:|lambda:InvokeFunction|states:/,
    );
    // api-reminders: table + GSI1 + LSI2 (009 F-3) + LSI1 (010 F-1), no S3/KMS.
    const rem = JSON.stringify(statementsOfFunction('RemindersFunction'));
    expect(rem).not.toMatch(/s3:|kms:/);
  });

  it('[NFR-009] [NFR-013] 006: api-documents (10) and api-contacts (6) routes equal the contract, every one on the JWT authorizer', () => {
    const contract = readFileSync(
      new URL('../../../specs/006-documents-vet-contacts/contracts/openapi.yaml', import.meta.url),
      'utf8',
    );
    const expected: string[] = [];
    let path = '';
    for (const line of contract.split(/\r?\n/)) {
      const p = /^ {2}(\/[^:]+):\s*$/.exec(line);
      if (p) path = p[1]!;
      const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
      if (m && path !== '') expected.push(m[1]!.toUpperCase() + ' /v1' + path);
    }
    const actual = [...DOCUMENTS_ROUTES, ...CONTACTS_ROUTES].map((r) => r.method + ' ' + r.path);
    expect(DOCUMENTS_ROUTES).toHaveLength(10);
    expect(CONTACTS_ROUTES).toHaveLength(6);
    expect([...actual].sort()).toEqual([...expected].sort());
    const routes = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).map(
      (r) => r.Properties as Json,
    );
    for (const key of actual) {
      const found = routes.filter((r) => r.RouteKey === key);
      expect(found, key).toHaveLength(1);
      expect(found[0]!.AuthorizationType, key).toBe('JWT');
      expect(found[0]!.AuthorizerId, key).toBeDefined();
    }
    // Each function owns its own routes (no route of one integration on the other).
    const integrationOf = (key: string): string =>
      JSON.stringify(routes.find((r) => r.RouteKey === key)!.Target);
    for (const { method, path: pth } of DOCUMENTS_ROUTES)
      expect(integrationOf(method + ' ' + pth)).toContain('DocumentsIntegration');
    for (const { method, path: pth } of CONTACTS_ROUTES)
      expect(integrationOf(method + ' ' + pth)).toContain('ContactsIntegration');
    template.hasOutput('DocumentsApiFunctionName', {});
    template.hasOutput('ContactsApiFunctionName', {});
  });

  it('[NFR-011] POST /v1/documents/uploads is throttled 2/5 and is the only document or contact route with its own throttle', () => {
    const settings = props(template, 'AWS::ApiGatewayV2::Stage').RouteSettings as Record<
      string,
      Json
    >;
    expect(DOCUMENT_UPLOAD_ROUTE_KEY).toBe('POST /v1/documents/uploads');
    expect(settings[DOCUMENT_UPLOAD_ROUTE_KEY]).toEqual({
      ThrottlingRateLimit: DOCUMENT_UPLOAD_THROTTLE.rateLimit,
      ThrottlingBurstLimit: DOCUMENT_UPLOAD_THROTTLE.burstLimit,
    });
    expect(DOCUMENT_UPLOAD_THROTTLE).toEqual({ rateLimit: 2, burstLimit: 5 });
    expect(
      Object.keys(settings).filter((k) => k.includes('/documents') || k.includes('/contacts')),
    ).toEqual([DOCUMENT_UPLOAD_ROUTE_KEY]);
  });

  it('[NFR-001] api-documents: 512 MB / 10 s, arm64, Node 22, X-Ray, env; api-contacts: 512 MB / 10 s, no bucket env', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'truffe-pet-health-' + env + '-api-documents',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 10,
      TracingConfig: { Mode: 'Active' },
      Environment: {
        Variables: Match.objectLike({
          MAIN_TABLE_NAME: Match.anyValue(),
          DOCUMENTS_BUCKET: Match.anyValue(),
          APP_ENV: env,
          POWERTOOLS_SERVICE_NAME: 'api-documents',
        }),
      },
    });
    const contacts = Object.values(template.findResources('AWS::Lambda::Function')).find(
      (r) => (r.Properties as Json).FunctionName === 'truffe-pet-health-' + env + '-api-contacts',
    )!.Properties as Json;
    expect(contacts.Runtime).toBe('nodejs22.x');
    expect(contacts.Architectures).toEqual(['arm64']);
    expect(contacts.MemorySize).toBe(512);
    expect(contacts.Timeout).toBe(10);
    expect(contacts.TracingConfig).toEqual({ Mode: 'Active' });
    const vars = (contacts.Environment as { Variables: Record<string, unknown> }).Variables;
    expect(vars.MAIN_TABLE_NAME).toBeDefined();
    expect(vars.DOCUMENTS_BUCKET).toBeUndefined();
    expect(vars.POWERTOOLS_SERVICE_NAME).toBe('api-contacts');
  });

  it('[NFR-013] [NFR-014] [NFR-012] api-documents grants exact (D21): table + LSI1 only, PutObject on uploads/*/docs/*, GetObject on vault/*, deletes on both, KMS via S3, both HMAC keys; nothing else', () => {
    const statements = statementsOfFunction('DocumentsFunction');
    const json = JSON.stringify(statements);
    const byAction = (action: string): typeof statements =>
      statements.filter((st) => [st.Action].flat().includes(action));
    // DynamoDB
    const main = byAction('dynamodb:GetItem');
    expect(main).toHaveLength(1);
    expect([main[0]!.Action].flat().sort()).toEqual([...DOCUMENTS_TABLE_ACTIONS].sort());
    // F-1 (iam-reconciliation): BatchWriteItem is used only by the pet purge, never by api-documents
    expect([main[0]!.Action].flat()).not.toContain('dynamodb:BatchWriteItem');
    expect(json).not.toContain('dynamodb:BatchWriteItem');
    const tableResources = main[0]!.Resource as unknown[];
    expect(tableResources).toHaveLength(2);
    expect(JSON.stringify(tableResources)).toContain('/index/LSI1');
    expect(JSON.stringify(tableResources)).not.toMatch(/LSI2|GSI1|GSI2|\/index\/\*/);
    // S3: one statement per action set, each on its prefixes only
    const put = byAction('s3:PutObject');
    expect(put).toHaveLength(1);
    expect([put[0]!.Action].flat()).toEqual(['s3:PutObject']);
    expect(JSON.stringify(put[0]!.Resource)).toContain('uploads/*/docs/*');
    expect(JSON.stringify(put[0]!.Resource)).not.toMatch(/photos|vault/);
    const get = byAction('s3:GetObject');
    expect(get).toHaveLength(1);
    expect([get[0]!.Action].flat()).toEqual(['s3:GetObject']);
    expect(JSON.stringify(get[0]!.Resource)).toContain('/vault/*');
    expect(JSON.stringify(get[0]!.Resource)).not.toContain('uploads');
    const del = byAction('s3:DeleteObject');
    expect(del).toHaveLength(1);
    expect([del[0]!.Action].flat()).toEqual(['s3:DeleteObject']);
    expect(JSON.stringify(del[0]!.Resource)).toContain('/vault/*');
    expect(JSON.stringify(del[0]!.Resource)).toContain('uploads/*/docs/*');
    expect(JSON.stringify(del[0]!.Resource)).not.toContain('photos');
    // KMS via S3 only
    const kms = statements.filter((st) => [st.Action].flat().some((a) => a.startsWith('kms:')));
    expect(kms).toHaveLength(1);
    expect([kms[0]!.Action].flat().sort()).toEqual(['kms:Decrypt', 'kms:GenerateDataKey']);
    expect(kms[0]!.Condition).toEqual({
      StringEquals: { 'kms:ViaService': 's3.eu-west-1.amazonaws.com' },
    });
    // SSM
    const ssm = JSON.stringify(byAction('ssm:GetParameter').map((st) => st.Resource));
    expect(ssm).toContain('api/cursor-hmac-key');
    expect(ssm).toContain('api/email-hmac-key');
    // Assert-absent list (iam-precheck section 9)
    expect(json).not.toMatch(
      /dynamodb:Scan|dynamodb:PartiQL|dynamodb:\*|TransactWriteItems|s3:\*|s3:PutObjectTagging|s3:DeleteObjectVersion|s3:GetObjectVersion|s3:ListBucket|s3:GetObjectTagging|ses:|cognito-idp:|lambda:InvokeFunction|states:/,
    );
  });

  it('[NFR-013] api-contacts grants exact (D21): table + LSI1 + GSI1, no BatchWriteItem, email HMAC key only, no S3 and no KMS', () => {
    const statements = statementsOfFunction('ContactsFunction');
    const json = JSON.stringify(statements);
    const main = statements.filter((st) => [st.Action].flat().includes('dynamodb:GetItem'));
    expect(main).toHaveLength(1);
    expect([main[0]!.Action].flat().sort()).toEqual([...CONTACTS_TABLE_ACTIONS].sort());
    expect([main[0]!.Action].flat()).toContain('dynamodb:ConditionCheckItem');
    // F-2 (iam-reconciliation): api-contacts has no BatchGetItem use (R-07)
    expect([main[0]!.Action].flat()).not.toContain('dynamodb:BatchGetItem');
    expect(json).not.toContain('dynamodb:BatchGetItem');
    const resources = JSON.stringify(main[0]!.Resource);
    expect(resources).toContain('/index/LSI1');
    expect(resources).toContain('/index/GSI1');
    expect(resources).not.toMatch(/LSI2|GSI2|\/index\/\*/);
    expect(main[0]!.Resource as unknown[]).toHaveLength(3);
    const ssm = JSON.stringify(
      statements
        .filter((st) => [st.Action].flat().includes('ssm:GetParameter'))
        .map((st) => st.Resource),
    );
    expect(ssm).toContain('api/email-hmac-key');
    expect(ssm).not.toContain('api/cursor-hmac-key');
    expect(json).not.toMatch(
      /dynamodb:Scan|dynamodb:PartiQL|dynamodb:\*|dynamodb:BatchWriteItem|s3:|kms:|ses:|cognito-idp:|lambda:InvokeFunction|states:/,
    );
  });

  it('[NFR-013] D1 api-records keeps no S3 and no KMS statement after 006, and its table grant is unchanged', () => {
    const statements = statementsOfFunction('RecordsFunction');
    expect(JSON.stringify(statements)).not.toMatch(/s3:|kms:/);
    const main = statements.filter((st) => [st.Action].flat().includes('dynamodb:GetItem'));
    expect([main[0]!.Action].flat().sort()).toEqual([...RECORDS_TABLE_ACTIONS].sort());
    expect(main[0]!.Resource as unknown[]).toHaveLength(4);
    // api-pets reads CONTACT# with its existing GetItem on the table; it gains no S3 action beyond 003.
    const pets = JSON.stringify(statementsOfFunction('PetsFunction'));
    expect(pets).not.toMatch(/\/vault\/|\/docs\//);
  });

  it('[FR-099] [FR-098] [FR-100] changed 001-003 grants: BatchWriteItem on api-pets and api-account; api-identity unchanged (Put/Update cover writeNotification)', () => {
    const batch = (fn: string): number =>
      statementsOfFunction(fn).filter((st) =>
        [st.Action].flat().includes('dynamodb:BatchWriteItem'),
      ).length;
    expect(batch('PetsFunction')).toBe(1);
    expect(batch('AccountFunction')).toBe(1);
    expect(batch('IdentityFunction')).toBe(0);
    expect(batch('AdminFunction')).toBe(0);
    expect(PETS_TABLE_ACTIONS).toContain('dynamodb:BatchWriteItem');
    for (const action of ['dynamodb:PutItem', 'dynamodb:UpdateItem']) {
      expect(
        statementsOfFunction('IdentityFunction').some((st) => [st.Action].flat().includes(action)),
      ).toBe(true);
    }
  });
}

describe('Api stack, dev fallback mode', () => {
  const result = synth({ env: 'dev' });
  const template = result.template('Api');
  commonSuite(template, 'dev');

  it('[PFR-013] CORS origins: web origin and http://localhost:5173', () => {
    const cors = props(template, 'AWS::ApiGatewayV2::Api').CorsConfiguration as {
      AllowOrigins: unknown[];
    };
    expect(cors.AllowOrigins).toHaveLength(2);
    expect(cors.AllowOrigins).toContain('http://localhost:5173');
  });

  it('[PFR-013] [PLT-09] has no domain resources in fallback mode', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::DomainName', 0);
    template.resourceCountIs('AWS::ApiGatewayV2::ApiMapping', 0);
    template.resourceCountIs('AWS::CertificateManager::Certificate', 0);
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
  });

  it('[PFR-013] ApiUrl is the execute-api URL and ApiExecuteUrl equals it', () => {
    expect(JSON.stringify(outputValue(template, 'ApiUrl'))).toContain('execute-api');
    expect(outputValue(template, 'ApiUrl')).toEqual(outputValue(template, 'ApiExecuteUrl'));
  });
});

describe('Api stack, prod (allowNoDomain)', () => {
  const result = synth({ env: 'prod', allowNoDomain: true });
  const template = result.template('Api');
  commonSuite(template, 'prod');

  it('[PFR-013] CORS origins: the web origin only', () => {
    const cors = props(template, 'AWS::ApiGatewayV2::Api').CorsConfiguration as {
      AllowOrigins: unknown[];
    };
    expect(cors.AllowOrigins).toHaveLength(1);
    expect(JSON.stringify(cors.AllowOrigins)).not.toContain('localhost');
  });

  it('[PFR-013] [PLT-09] has no domain resources without a domain', () => {
    template.resourceCountIs('AWS::ApiGatewayV2::DomainName', 0);
    template.resourceCountIs('AWS::CertificateManager::Certificate', 0);
  });

  it('[PFR-013] retains the access log group in prod', () => {
    const groups = template.findResources('AWS::Logs::LogGroup', {
      Properties: { LogGroupName: '/truffe-pet-health/prod/api-access' },
    });
    for (const group of Object.values(groups)) expect(group.DeletionPolicy).toBe('Retain');
  });
});

describe('Api stack, dev domain mode', () => {
  const result = synth({ env: 'dev', domain: true });
  const template = result.template('Api');
  commonSuite(template, 'dev');
  const apiHost = `api.dev.${TEST_DOMAIN.name}`;

  it('[PFR-013] [PLT-09] [NFR-009] creates the regional certificate, TLS 1.2 domain, mapping and alias', () => {
    template.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: apiHost,
      ValidationMethod: 'DNS',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::DomainName', {
      DomainName: apiHost,
      DomainNameConfigurations: [
        Match.objectLike({ EndpointType: 'REGIONAL', SecurityPolicy: 'TLS_1_2' }),
      ],
    });
    template.resourceCountIs('AWS::ApiGatewayV2::ApiMapping', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::ApiMapping', { Stage: '$default' });
    template.hasResourceProperties('AWS::Route53::RecordSet', {
      Name: `${apiHost}.`,
      Type: 'A',
      HostedZoneId: TEST_DOMAIN.hostedZoneId,
      AliasTarget: Match.anyValue(),
    });
  });

  it('[PFR-013] CORS origins: https://dev.<domain> and http://localhost:5173', () => {
    const cors = props(template, 'AWS::ApiGatewayV2::Api').CorsConfiguration as {
      AllowOrigins: string[];
    };
    expect([...cors.AllowOrigins].sort()).toEqual(
      ['http://localhost:5173', `https://dev.${TEST_DOMAIN.name}`].sort(),
    );
  });

  it('[PFR-013] ApiUrl is the custom domain with a trailing slash, ApiExecuteUrl the execute-api URL', () => {
    expect(outputValue(template, 'ApiUrl')).toBe(`https://${apiHost}/`);
    expect(JSON.stringify(outputValue(template, 'ApiExecuteUrl'))).toContain('execute-api');
  });
});
