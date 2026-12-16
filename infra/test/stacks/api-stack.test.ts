// Api stack assertions (T050): HTTP API, JWT authorizer, routes, throttling, access logs, CORS,
// platform function, domain mode resources, outputs. [PLT-04] [PLT-09] [PFR-013] [PFR-014]
// [NFR-005] [NFR-009]
import { Match, type Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_LOG_FORMAT,
  HEALTH_ROUTE_KEY,
  HEALTH_THROTTLE,
} from '../../lib/stacks/api-stack.ts';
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
    expect(entries.map((r) => r.RouteKey).sort()).toEqual([
      'GET /v1/health',
      'GET /v1/platform/whoami',
    ]);
    for (const route of entries) {
      if (route.RouteKey === HEALTH_ROUTE_KEY) {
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
      },
    });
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
    const secured = routes.filter((r) => r.RouteKey !== HEALTH_ROUTE_KEY);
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
