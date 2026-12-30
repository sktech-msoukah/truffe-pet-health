// Platform middleware composition used by every context Lambda [PFR-015] [NFR-009] [NFR-029].
//
// Order (middy runs `before` in `use` order, `after` and `onError` in reverse order):
//   0a. captureLambdaHandler Powertools Tracer (X-Ray active, NFR-029): first in, last out, so the `## handler`
//                           subsegment spans the whole chain. ColdStart and Service annotations; the response is
//                           NOT captured as metadata (it may hold personal data). Off when
//                           POWERTOOLS_TRACE_ENABLED=false (unit tests) or outside Lambda.
//   0b. logMetrics          Powertools Metrics: `ColdStart` metric on the first invocation, stored metrics flushed
//                           (EMF) after the response and on error. Off when POWERTOOLS_METRICS_DISABLED=true.
//   1. injectLambdaContext  Powertools Lambda context on every log line, event never logged (LOG_EVENT),
//                           per-request keys reset after the request (resetKeys), so no correlation id leaks
//                           into the next invocation.
//   2. correlationId        resolves the id, sets it on the logger, echoes `x-correlation-id` on every
//                           response, errors included (its onError runs after the error handler).
//   3. errorHandler         maps any error to `{ code, message, details? }` with `toApiError()`.
//   4. authContext          typed claims; 401 before any input is looked at.
//   4b. sessionGuard        PROFILE epoch check (D6, CL-08): 401 when the session was invalidated.
//   4c. staffGuard          token role AND live Cognito check (TOTP + group), 404 otherwise (D8), only with `staff`.
//   5. validate             Zod parsing of path, query and body; 400 `VALIDATION_FAILED`.
//
// Three entry points:
//   - `httpHandler(options, fn)`: the full chain around one handler (single-route Lambdas).
//   - `withPlatform(handler)`: steps 0 to 3 around any handler, for example an `@middy/http-router` router.
//   - `route(options, fn)`: steps 4 and 5 around one route handler of such a router.
import type { Logger } from '@aws-lambda-powertools/logger';
import { injectLambdaContext } from '@aws-lambda-powertools/logger/middleware';
import type { Metrics } from '@aws-lambda-powertools/metrics';
import { logMetrics } from '@aws-lambda-powertools/metrics/middleware';
import type { Tracer } from '@aws-lambda-powertools/tracer';
import { captureLambdaHandler } from '@aws-lambda-powertools/tracer/middleware';
import middy, { type MiddyfiedHandler } from '@middy/core';
import { UnauthorizedError } from '../errors.ts';
import {
  LOG_EVENT,
  logger as platformLogger,
  metrics as platformMetrics,
  tracer as platformTracer,
} from '../logger.ts';
import { authContext } from './auth-context.ts';
import { correlationId } from './correlation-id.ts';
import { errorHandler } from './error-handler.ts';
import type {
  AuthContext,
  HttpEvent,
  HttpResult,
  PlatformContext,
  PlatformRequest,
} from './types.ts';
import { rateLimit, type RateLimitOptions } from './rate-limit.ts';
import { sessionGuard, type SessionGuardOptions } from './session-guard.ts';
import { staffGuard, type StaffGuardOptions } from './staff-guard.ts';
import { validate, type RequestSchemas } from './validate.ts';

export * from './auth-context.ts';
export * from './correlation-id.ts';
export * from './error-handler.ts';
export * from './rate-limit.ts';
export * from './session-guard.ts';
export * from './staff-guard.ts';
export * from './types.ts';
export * from './validate.ts';

export interface RouteOptions<
  TPath = undefined,
  TQuery = undefined,
  TBody = undefined,
  TPublic extends boolean = false,
> {
  /** Route listed in `PUBLIC_ROUTES` (no JWT authorizer): no auth context. Default: protected. */
  public?: TPublic;
  /** Zod schemas of packages/shared for the parts of the request the handler reads. */
  schemas?: RequestSchemas<TPath, TQuery, TBody>;
  /** Rate limits (ADR-0012, NFR-011) applied after auth and validation; first exceeded limit gives 429. */
  rateLimit?: readonly RateLimitOptions[];
  /** Session guard overrides (profile reader, clock); tests only. Every non-public route is guarded (D6). */
  session?: Pick<SessionGuardOptions, 'readProfile' | 'now'>;
  /** Back-office route (CL-16, D8): token role AND live Cognito check (TOTP + group), else 404. `readStaff`/`now` for tests. */
  staff?: Pick<StaffGuardOptions, 'roles' | 'readStaff' | 'now'>;
  /** Works without a PROFILE (only `POST /v1/me/consents`, CL-19): the guard then lets a missing profile through. */
  allowWithoutProfile?: boolean;
  /** Allow-list route (CL-02, D7): skips the acceptance gate (pending Terms/Privacy/DISC-1 acceptances). */
  allowPendingAcceptances?: boolean;
}

export interface PlatformOptions {
  /** Logger of the Lambda (default: the platform singleton). */
  logger?: Logger;
  /** Tracer of the Lambda (default: the platform singleton). */
  tracer?: Tracer;
  /** Metrics of the Lambda (default: the platform singleton). */
  metrics?: Metrics;
}

/** Cold-start metric emitted by `logMetrics` (one EMF line on the first invocation only). */
export const CAPTURE_COLD_START_METRIC = true;

/** Lambda responses are never added to the trace: they may hold personal or health data. */
export const CAPTURE_RESPONSE_IN_TRACE = false;

export type HttpHandlerOptions<
  TPath = undefined,
  TQuery = undefined,
  TBody = undefined,
  TPublic extends boolean = false,
> = RouteOptions<TPath, TQuery, TBody, TPublic> & PlatformOptions;

/** What a platform handler receives. */
export interface HttpRequest<
  TPath = undefined,
  TQuery = undefined,
  TBody = undefined,
  TPublic extends boolean = false,
> {
  event: HttpEvent;
  context: PlatformContext;
  correlationId: string | undefined;
  /** Always set on protected routes; `undefined` on public routes. */
  auth: TPublic extends true ? undefined : AuthContext;
  path: TPath;
  query: TQuery;
  body: TBody;
}

export type HttpRequestHandler<TPath, TQuery, TBody, TPublic extends boolean> = (
  request: HttpRequest<TPath, TQuery, TBody, TPublic>,
) => HttpResult | Promise<HttpResult>;

export type PlatformHandler = MiddyfiedHandler<HttpEvent, HttpResult, Error, PlatformContext>;

/** Adapts a platform handler to the Lambda signature, reading what the middleware stored on the context. */
const bind =
  <TPath, TQuery, TBody, TPublic extends boolean>(
    isPublic: boolean,
    fn: HttpRequestHandler<TPath, TQuery, TBody, TPublic>,
  ) =>
  async (event: HttpEvent, context: PlatformContext): Promise<HttpResult> => {
    const { auth, input } = context;
    // Defensive: the auth-context middleware always runs first on protected routes.
    if (!isPublic && auth === undefined) throw new UnauthorizedError();
    return fn({
      event,
      context,
      correlationId: context.correlationId,
      auth: (isPublic ? undefined : auth) as TPublic extends true ? undefined : AuthContext,
      path: input?.path as TPath,
      query: input?.query as TQuery,
      body: input?.body as TBody,
    });
  };

const platformChain = (handler: PlatformHandler, options: PlatformOptions): PlatformHandler => {
  const log = options.logger ?? platformLogger;
  return handler
    .use(
      captureLambdaHandler(options.tracer ?? platformTracer, {
        captureResponse: CAPTURE_RESPONSE_IN_TRACE,
      }),
    )
    .use(
      logMetrics(options.metrics ?? platformMetrics, {
        captureColdStartMetric: CAPTURE_COLD_START_METRIC,
      }),
    )
    .use(injectLambdaContext(log, { logEvent: LOG_EVENT, resetKeys: true }))
    .use(correlationId({ logger: log }))
    .use(errorHandler({ logger: log }));
};

const routeChain = (
  handler: PlatformHandler,
  options: RouteOptions<unknown, unknown, unknown, boolean>,
): PlatformHandler => {
  handler
    .use({
      name: 'platform-route-kind',
      before: (request: PlatformRequest) => {
        request.context.publicRoute = options.public === true;
      },
    })
    .use(authContext({ public: options.public === true }))
    .use(
      sessionGuard({
        ...options.session,
        public: options.public === true,
        allowWithoutProfile: options.allowWithoutProfile === true,
        allowPendingAcceptances: options.allowPendingAcceptances === true,
      }),
    );
  if (options.staff !== undefined) handler.use(staffGuard(options.staff));
  const chained = handler.use(validate(options.schemas ?? {}));
  const limits = options.rateLimit ?? [];
  return limits.length === 0 ? chained : chained.use(rateLimit(limits));
};

/**
 * Steps 0 to 3 (Tracer, Metrics, Powertools logger context, correlation id, error handler) around any Lambda
 * handler.
 * Typical use: `export const handler = withPlatform(httpRouterHandler(routes))`.
 */
export const withPlatform = (
  handler: (event: HttpEvent, context: PlatformContext) => HttpResult | Promise<HttpResult>,
  options: PlatformOptions = {},
): PlatformHandler =>
  platformChain(middy<HttpEvent, HttpResult, Error, PlatformContext>(handler), options);

/** Steps 4 and 5 (auth context, validation) around one route handler of a router wrapped by `withPlatform`. */
export const route = <
  TPath = undefined,
  TQuery = undefined,
  TBody = undefined,
  TPublic extends boolean = false,
>(
  options: RouteOptions<TPath, TQuery, TBody, TPublic>,
  fn: HttpRequestHandler<TPath, TQuery, TBody, TPublic>,
): PlatformHandler =>
  routeChain(
    middy<HttpEvent, HttpResult, Error, PlatformContext>(bind(options.public === true, fn)),
    options,
  );

/** The full chain (steps 0 to 5) around one handler. */
export const httpHandler = <
  TPath = undefined,
  TQuery = undefined,
  TBody = undefined,
  TPublic extends boolean = false,
>(
  options: HttpHandlerOptions<TPath, TQuery, TBody, TPublic>,
  fn: HttpRequestHandler<TPath, TQuery, TBody, TPublic>,
): PlatformHandler =>
  routeChain(
    platformChain(
      middy<HttpEvent, HttpResult, Error, PlatformContext>(bind(options.public === true, fn)),
      options,
    ),
    options,
  );
