// T014: route construct, authorizer by default and the PUBLIC_ROUTES allow-list.
// [PLT-04] [PFR-013] [NFR-009]
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { HttpApi, HttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpUrlIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { describe, expect, it } from 'vitest';
import {
  ApiRouteError,
  ApiRoutes,
  isPublicRouteKey,
  PUBLIC_ROUTES,
} from '../../lib/constructs/api-routes.ts';

const ISSUER = 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_TEST';

function fixture(options: { defaultAuthorizer?: boolean } = {}) {
  const app = new App();
  const stack = new Stack(app, 'RoutesTest', {
    env: { account: '000000000000', region: 'eu-west-1' },
  });
  const authorizer = new HttpJwtAuthorizer('JwtAuthorizer', ISSUER, {
    jwtAudience: ['test-client-id'],
  });
  const httpApi = new HttpApi(stack, 'Api', {
    ...(options.defaultAuthorizer === true && { defaultAuthorizer: authorizer }),
  });
  const routes = new ApiRoutes(stack, 'Routes', { httpApi, authorizer });
  const integration = new HttpUrlIntegration('Backend', 'https://example.org');
  return { stack, routes, integration };
}

function routeByKey(template: Template, key: string): Record<string, unknown> {
  const found = Object.values(template.findResources('AWS::ApiGatewayV2::Route')).find(
    (r) => (r as { Properties: { RouteKey: string } }).Properties.RouteKey === key,
  ) as { Properties: Record<string, unknown> } | undefined;
  if (found === undefined) throw new Error(`Route ${key} not found`);
  return found.Properties;
}

describe('ApiRoutes (T014)', () => {
  it('[PLT-04] [PFR-013] [FR-001] PUBLIC_ROUTES lists exactly the 5 public routes', () => {
    expect(PUBLIC_ROUTES).toEqual([
      'GET /v1/health',
      'POST /v1/auth/sign-up',
      'POST /v1/auth/resend-code',
      'POST /v1/email/unsubscribe',
      'GET /v1/public/rules',
    ]);
    expect(isPublicRouteKey('POST /v1/email/unsubscribe')).toBe(true);
    expect(isPublicRouteKey('GET /v1/email/unsubscribe')).toBe(false);
    expect(isPublicRouteKey('POST /v1/auth/sign-up')).toBe(true);
    expect(isPublicRouteKey('POST /v1/auth/resend-code')).toBe(true);
    expect(isPublicRouteKey('POST /v1/me/password')).toBe(false);
    expect(isPublicRouteKey('GET /v1/health')).toBe(true);
    expect(isPublicRouteKey('GET /v1/platform/whoami')).toBe(false);
    expect(isPublicRouteKey('POST /v1/health')).toBe(false);
  });

  it('[PLT-04] [PFR-013] [NFR-009] adds a listed public route without an authorizer', () => {
    const { stack, routes, integration } = fixture();
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/health', integration, public: true });
    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 0);
    const props = routeByKey(template, 'GET /v1/health');
    expect(props.AuthorizationType).toBe('NONE');
    expect(props.AuthorizerId).toBeUndefined();
    expect(routes.publicRouteKeys).toEqual(['GET /v1/health']);
  });

  it('[PLT-04] [PFR-013] [NFR-009] keeps a public route at NONE even with an API default authorizer', () => {
    const { stack, routes, integration } = fixture({ defaultAuthorizer: true });
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/health', integration });
    const props = routeByKey(Template.fromStack(stack), 'GET /v1/health');
    expect(props.AuthorizationType).toBe('NONE');
    expect(props.AuthorizerId).toBeUndefined();
  });

  it('[PLT-04] [PFR-013] [NFR-009] attaches the JWT authorizer to a protected route by default', () => {
    const { stack, routes, integration } = fixture();
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/platform/whoami', integration });
    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      AuthorizerType: 'JWT',
      IdentitySource: ['$request.header.Authorization'],
      JwtConfiguration: { Issuer: ISSUER, Audience: ['test-client-id'] },
    });
    const authorizerId = Object.keys(template.findResources('AWS::ApiGatewayV2::Authorizer'))[0];
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /v1/platform/whoami',
      AuthorizationType: 'JWT',
      AuthorizerId: { Ref: authorizerId },
    });
    expect(routes.publicRouteKeys).toEqual([]);
  });

  it('[PLT-04] [PFR-013] [NFR-009] every route not in PUBLIC_ROUTES gets the authorizer', () => {
    const { stack, routes, integration } = fixture();
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/health', integration });
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/platform/whoami', integration });
    routes.addRoute({ method: HttpMethod.POST, path: '/v1/health', integration });
    routes.addRoute({ method: HttpMethod.PUT, path: '/v1/pets/{petId}', integration });
    const template = Template.fromStack(stack);

    for (const [, route] of Object.entries(template.findResources('AWS::ApiGatewayV2::Route'))) {
      const props = (route as { Properties: { RouteKey: string; AuthorizationType: string } })
        .Properties;
      expect(props.AuthorizationType).toBe(isPublicRouteKey(props.RouteKey) ? 'NONE' : 'JWT');
    }
    template.resourceCountIs('AWS::ApiGatewayV2::Route', 4);
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'PUT /v1/pets/{petId}',
      AuthorizerId: Match.anyValue(),
    });
    expect(routes.routeKeys).toHaveLength(4);
  });

  it('[PLT-04] [PFR-013] [NFR-009] public: false forces the authorizer on a listed route', () => {
    const { stack, routes, integration } = fixture();
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/health', integration, public: false });
    expect(routeByKey(Template.fromStack(stack), 'GET /v1/health').AuthorizationType).toBe('JWT');
  });

  it('[PLT-04] [PFR-013] [NFR-009] throws when public: true is requested for a non-listed route', () => {
    const { routes, integration } = fixture();
    expect(() =>
      routes.addRoute({
        method: HttpMethod.GET,
        path: '/v1/platform/whoami',
        integration,
        public: true,
      }),
    ).toThrow(ApiRouteError);
    expect(() =>
      routes.addRoute({ method: HttpMethod.POST, path: '/v1/health', integration, public: true }),
    ).toThrow(/cannot be public/);
    expect(routes.routeKeys).toEqual([]);
  });

  it('[PFR-013] rejects duplicate route keys and paths without a leading slash', () => {
    const { routes, integration } = fixture();
    routes.addRoute({ method: HttpMethod.GET, path: '/v1/platform/whoami', integration });
    expect(() =>
      routes.addRoute({ method: HttpMethod.GET, path: '/v1/platform/whoami', integration }),
    ).toThrow(/already defined/);
    expect(() => routes.addRoute({ method: HttpMethod.GET, path: 'v1/x', integration })).toThrow(
      ApiRouteError,
    );
  });
});
