// Test fixtures of the platform middleware: HTTP API v2 events (@types/aws-lambda) and a Lambda context.
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyStructuredResultV2,
  Context,
} from 'aws-lambda';
import type { PlatformContext } from './types.ts';

export const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
export const CLIENT_ID = '1example23456789abcdefghij';
export const REQUEST_ID = 'JKJaXmPLvHcESHA=';
export const AWS_REQUEST_ID = 'c6af9ac6-7b61-11e6-9a41-93e8deadbeef';
export const BEARER = 'Bearer eyJraWQiOiJzZWNyZXQtdG9rZW4ifQ.payload.signature';

export type Claims = Record<string, string | number | boolean | string[]>;

export const accessClaims = (overrides: Claims = {}): Claims => ({
  sub: SUB,
  'cognito:groups': '[admin support]',
  token_use: 'access',
  client_id: CLIENT_ID,
  auth_time: '1764324000',
  iat: '1764324000',
  exp: '1764327600',
  username: 'jane.doe@example.org',
  ...overrides,
});

const requestContextBase = (
  method: string,
  path: string,
): APIGatewayProxyEventV2['requestContext'] => ({
  accountId: '123456789012',
  apiId: 'abc123',
  domainName: 'abc123.execute-api.eu-west-1.amazonaws.com',
  domainPrefix: 'abc123',
  http: { method, path, protocol: 'HTTP/1.1', sourceIp: '203.0.113.7', userAgent: 'vitest-agent' },
  requestId: REQUEST_ID,
  routeKey: `${method} ${path}`,
  stage: '$default',
  time: '28/Nov/2026:10:00:00 +0000',
  timeEpoch: 1764324000000,
});

export interface EventOptions {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  pathParameters?: Record<string, string>;
  queryStringParameters?: Record<string, string>;
  body?: string;
  isBase64Encoded?: boolean;
}

const eventBase = (options: EventOptions): Omit<APIGatewayProxyEventV2, 'requestContext'> => {
  const method = options.method ?? 'GET';
  const path = options.path ?? '/v1/platform/whoami';
  const event: Omit<APIGatewayProxyEventV2, 'requestContext'> = {
    version: '2.0',
    routeKey: `${method} ${path}`,
    rawPath: path,
    rawQueryString: '',
    headers: {
      authorization: BEARER,
      'user-agent': 'vitest-agent',
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...options.headers,
    },
    isBase64Encoded: options.isBase64Encoded ?? false,
  };
  if (options.pathParameters !== undefined) event.pathParameters = options.pathParameters;
  if (options.queryStringParameters !== undefined)
    event.queryStringParameters = options.queryStringParameters;
  if (options.body !== undefined) event.body = options.body;
  return event;
};

/** Event of a protected route (JWT authorizer). */
export const jwtEvent = (
  options: EventOptions & { claims?: Claims } = {},
): APIGatewayProxyEventV2WithJWTAuthorizer => {
  const base = eventBase(options);
  return {
    ...base,
    requestContext: {
      ...requestContextBase(options.method ?? 'GET', base.rawPath),
      authorizer: {
        principalId: '',
        integrationLatency: 0,
        jwt: {
          claims: options.claims ?? accessClaims(),
          scopes: ['aws.cognito.signin.user.admin'],
        },
      },
    },
  };
};

/** Event of a public route (no authorizer block). */
export const publicEvent = (options: EventOptions = {}): APIGatewayProxyEventV2 => {
  const base = eventBase({ path: '/v1/health', ...options });
  return { ...base, requestContext: requestContextBase(options.method ?? 'GET', base.rawPath) };
};

export const lambdaContext = (): PlatformContext => {
  const context: Context = {
    callbackWaitsForEmptyEventLoop: false,
    functionName: 'truffe-pet-health-dev-api-platform',
    functionVersion: '$LATEST',
    invokedFunctionArn:
      'arn:aws:lambda:eu-west-1:123456789012:function:truffe-pet-health-dev-api-platform',
    memoryLimitInMB: '256',
    awsRequestId: AWS_REQUEST_ID,
    logGroupName: '/aws/lambda/truffe-pet-health-dev-api-platform',
    logStreamName: '2026/11/28/[$LATEST]abcdef',
    getRemainingTimeInMillis: () => 10_000,
    done: () => undefined,
    fail: () => undefined,
    succeed: () => undefined,
  };
  return context;
};

/** Narrows a handler result to the structured form and parses its JSON body. */
export const asStructured = (
  result: unknown,
): APIGatewayProxyStructuredResultV2 & { statusCode: number; headers: Record<string, string> } =>
  result as APIGatewayProxyStructuredResultV2 & {
    statusCode: number;
    headers: Record<string, string>;
  };

export const bodyOf = (result: unknown): unknown => JSON.parse(asStructured(result).body ?? 'null');
