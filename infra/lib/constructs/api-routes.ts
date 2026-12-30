// Route construct of the HTTP API (T014, plan D18/D19, skill §5): every route gets the JWT
// authorizer unless its route key is listed in PUBLIC_ROUTES. Asking for `public: true` on any
// other route throws at synth time, so a public route can only be added by editing this list
// (reviewed change). [PLT-04] [PFR-013] [NFR-009]
import {
  HttpNoneAuthorizer,
  type HttpApi,
  HttpRoute,
  HttpRouteKey,
  type HttpMethod,
  type HttpRouteIntegration,
  type IHttpRouteAuthorizer,
} from 'aws-cdk-lib/aws-apigatewayv2';
import { Construct } from 'constructs';

/** Route keys (`<METHOD> <path>`) allowed to have no authorizer. 000: the shallow health check;
 * 001: sign-up and resend-code (the caller has no token yet). */
export const PUBLIC_ROUTES = [
  'GET /v1/health',
  'POST /v1/auth/sign-up',
  'POST /v1/auth/resend-code',
  // 004 (T028): one-click unsubscribe; the caller is an email client and the HMAC token is the credential.
  'POST /v1/email/unsubscribe',
  // 009 (CL-15): the public rules page; no personal data, route throttle rate 5 / burst 10.
  'GET /v1/public/rules',
] as const;
export type PublicRouteKey = (typeof PUBLIC_ROUTES)[number];

/** `true` when the route key is listed in PUBLIC_ROUTES. */
export function isPublicRouteKey(routeKey: string): routeKey is PublicRouteKey {
  return (PUBLIC_ROUTES as readonly string[]).includes(routeKey);
}

export class ApiRouteError extends Error {
  public override readonly name = 'ApiRouteError';
}

export interface ApiRoutesProps {
  readonly httpApi: HttpApi;
  /** The JWT authorizer (issuer = user pool, audience = web client id) attached by default. */
  readonly authorizer: IHttpRouteAuthorizer;
}

export interface AddRouteOptions {
  readonly method: HttpMethod;
  /** Path starting with `/`, for example `/v1/pets/{petId}`. */
  readonly path: string;
  readonly integration: HttpRouteIntegration;
  /**
   * Routes listed in PUBLIC_ROUTES are public by default; `public: false` forces the authorizer
   * on them. `public: true` on any route not listed in PUBLIC_ROUTES throws.
   */
  readonly public?: boolean;
}

const PATH = /^\/[A-Za-z0-9._~\-/{}+]*$/;

/** Builds the construct id of a route, for example `GET /v1/pets/{petId}` -> `GetV1PetsPetId`. */
function routeId(method: string, path: string): string {
  const words = [method, ...path.split(/[^A-Za-z0-9]+/)].filter((word) => word.length > 0);
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join('');
}

export class ApiRoutes extends Construct {
  private readonly httpApi: HttpApi;
  private readonly authorizer: IHttpRouteAuthorizer;
  private readonly keys = new Set<string>();
  private readonly publicKeys = new Set<string>();

  public constructor(scope: Construct, id: string, props: ApiRoutesProps) {
    super(scope, id);
    this.httpApi = props.httpApi;
    this.authorizer = props.authorizer;
  }

  /** Route keys added so far, in insertion order. */
  public get routeKeys(): readonly string[] {
    return [...this.keys];
  }

  /** Route keys added without an authorizer (always a subset of PUBLIC_ROUTES). */
  public get publicRouteKeys(): readonly string[] {
    return [...this.publicKeys];
  }

  public addRoute(options: AddRouteOptions): HttpRoute {
    const { method, path, integration } = options;
    if (!PATH.test(path)) {
      throw new ApiRouteError(`Invalid route path "${path}": it must start with "/".`);
    }
    const key = `${method} ${path}`;
    if (this.keys.has(key)) {
      throw new ApiRouteError(`Route "${key}" is already defined.`);
    }
    const listed = isPublicRouteKey(key);
    if (options.public === true && !listed) {
      throw new ApiRouteError(
        `Route "${key}" cannot be public: only ${PUBLIC_ROUTES.join(', ')} may skip the JWT ` +
          'authorizer (PUBLIC_ROUTES, PFR-013).',
      );
    }
    const isPublic = listed && options.public !== false;

    const route = new HttpRoute(this, routeId(method, path), {
      httpApi: this.httpApi,
      routeKey: HttpRouteKey.with(path, method),
      integration,
      // Explicit NONE so an API-level defaultAuthorizer can never leak onto a public route.
      authorizer: isPublic ? new HttpNoneAuthorizer() : this.authorizer,
    });
    this.keys.add(key);
    if (isPublic) this.publicKeys.add(key);
    return route;
  }
}
