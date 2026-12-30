// Shared types of the platform middleware [PFR-015].
// The middleware chain stores its per-request results on the Lambda context object (middy passes the same
// object to every middleware, to nested middy handlers such as http-router routes, and to the handler).
import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyEventV2WithJWTAuthorizer,
  APIGatewayProxyResultV2,
  Context,
} from 'aws-lambda';
import type { MiddlewareObj } from '@middy/core';
import type { StaffGroup } from '@truffe-pet-health/shared/api/whoami';

/**
 * HTTP API (payload v2) event. Protected routes carry `requestContext.authorizer.jwt`; public routes
 * (`PUBLIC_ROUTES`, 000: `GET /v1/health`) have no authorizer block.
 */
export type HttpEvent = APIGatewayProxyEventV2 | APIGatewayProxyEventV2WithJWTAuthorizer;

/** HTTP API (payload v2) result. Platform handlers return the structured form (`HttpResponse`). */
export type HttpResult = APIGatewayProxyResultV2;

/** Identity of the caller, read from the JWT claims validated by the API Gateway authorizer [NFR-009]. */
export interface AuthContext {
  /** Cognito `sub` (UUID). */
  readonly sub: string;
  /** Known staff groups of `cognito:groups` (unknown groups are dropped), unique, in contract order. */
  readonly groups: readonly StaffGroup[];
  /** Only access tokens are accepted (`token_use`). */
  readonly tokenUse: 'access';
  /** App client id (`client_id`). */
  readonly clientId: string;
  /** `auth_time` (epoch seconds) when present. */
  readonly authTime: number | undefined;
  /** `iat` (epoch seconds) when present. */
  readonly issuedAt: number | undefined;
}

/** Path, query and body after Zod validation. */
export interface ValidatedInput<TPath = unknown, TQuery = unknown, TBody = unknown> {
  readonly path: TPath;
  readonly query: TQuery;
  readonly body: TBody;
}

/** Lambda context enriched by the platform middleware. */
export type PlatformContext = Context & {
  /** Set by the correlation-id middleware. */
  correlationId?: string;
  /** Set by the auth-context middleware on protected routes. */
  auth?: AuthContext;
  /** Set by the staff-guard middleware: the roles confirmed by both the token and Cognito (D8). */
  staffRoles?: readonly StaffGroup[];
  /** Set by the validate middleware. */
  input?: ValidatedInput;
  /** Set by the route chain: the route is declared `public: true`, the only kind that may set a public cache policy. */
  publicRoute?: boolean;
};

/** Middy request of the platform chain. */
export interface PlatformRequest {
  event: HttpEvent;
  context: PlatformContext;
  response: HttpResult | null | undefined;
  error: unknown;
}

/** Middy middleware of the platform chain. */
export type PlatformMiddleware = MiddlewareObj<HttpEvent, HttpResult, Error, PlatformContext>;
