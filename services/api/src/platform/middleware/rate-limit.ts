// Rate-limit middleware and `consume()` [NFR-011] [FR-004] (ADR-0012).
// Fixed windows kept in the main table: `UpdateItem RATE#<scope>#<hash> / W#<windowStart> ADD count 1`, TTL =
// window end + 1 h (`TTL_SECONDS.rateLimitGrace`). Subjects (IP prefix, email, sub) are HMAC-hashed by the
// injected `subjectHash`, so neither an address nor an IP ever reaches the table or the logs.
// Over the limit: 429 `RATE_LIMITED` with the `retry-after` header and `details.retryAfter` (seconds).
// `consume()` is pure with respect to HTTP and is reused by the custom-message trigger (`resend-user`).
import { UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ATTR, keys, TTL_SECONDS } from '@truffe-pet-health/shared/model/keys';
import { RateLimitedError, ServiceUnavailableError } from '../errors.ts';
import { errorResponse } from '../http.ts';
import { logger as platformLogger } from '../logger.ts';
import type { PlatformMiddleware } from './types.ts';

export type RateLimitKey = 'ip' | 'email' | 'sub';

/** What `consume()` and the middleware need from the outside (DocumentClient, table, hashing, clock). */
export interface RateLimitDeps {
  client: Pick<DynamoDBDocumentClient, 'send'>;
  /** Main table name (`MAIN_TABLE_NAME`, set by CDK). */
  tableName: string;
  /**
   * Hash of the subject for the `rate-subject` HKDF subkey (T010). `raw` is the IP address, the email as typed
   * or the Cognito sub; the implementation normalises (`ipPrefix`, `normaliseEmail`) before hashing.
   */
  subjectHash: (key: RateLimitKey, raw: string) => Promise<string> | string;
  /** Clock in epoch milliseconds (tests). */
  now?: () => number;
}

export interface RateLimitOptions {
  /** Scope of the window, for example `signup-ip` (data-model §2.6). */
  scope: string;
  key: RateLimitKey;
  limit: number;
  windowSec: number;
  /**
   * What a limiter-store failure does for this scope (CL-26, D11). `true` (default): log a warning and let the request
   * through (availability). `false`: fail closed with 503 `SERVICE_UNAVAILABLE { reason: rate_limit_store_unavailable }`
   * and `Retry-After` (paid or abusable scopes: sign-up, uploads, imports, feedback, AI config, summary PDF).
   */
  failOpen?: boolean;
  /** Overrides the default dependencies (tests, Lambdas with a dedicated client). */
  deps?: RateLimitDeps;
}

export interface ConsumeInput {
  deps: RateLimitDeps;
  scope: string;
  /** Already hashed subject. */
  subjectHash: string;
  limit: number;
  windowSec: number;
}

export interface ConsumeResult {
  allowed: boolean;
  /** Hits in the current window, this one included. */
  count: number;
  limit: number;
  /** Seconds until the window ends (≥ 1). */
  retryAfter: number;
}

/** Counts one hit in the current fixed window. Throws DynamoDB errors: the caller decides fail-open or closed. */
export const consume = async (input: ConsumeInput): Promise<ConsumeResult> => {
  const { deps, scope, subjectHash, limit, windowSec } = input;
  const nowSec = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const windowStart = Math.floor(nowSec / windowSec) * windowSec;
  const windowEnd = windowStart + windowSec;
  const result = await deps.client.send(
    new UpdateCommand({
      TableName: deps.tableName,
      Key: keys.rateLimitWindow(scope, subjectHash, windowStart),
      UpdateExpression: 'ADD #count :one SET #ttl = :ttl, #entity = :entity',
      ExpressionAttributeNames: {
        '#count': 'count',
        '#ttl': ATTR.TTL,
        '#entity': ATTR.ENTITY_TYPE,
      },
      ExpressionAttributeValues: {
        ':one': 1,
        ':ttl': windowEnd + TTL_SECONDS.rateLimitGrace,
        ':entity': 'RateLimitWindow',
      },
      ReturnValues: 'UPDATED_NEW',
    }),
  );
  const count = Number(result.Attributes?.count ?? 1);
  return {
    allowed: count <= limit,
    count,
    limit,
    retryAfter: Math.max(1, windowEnd - nowSec),
  };
};

let defaultDeps: RateLimitDeps | (() => RateLimitDeps) | undefined;

/** Wires the default dependencies (client, table, hashing) once per Lambda; see `platform/rate-limit-deps`. */
export const setDefaultRateLimitDeps = (deps: RateLimitDeps | (() => RateLimitDeps)): void => {
  defaultDeps = deps;
};

const resolveDeps = (options: RateLimitOptions): RateLimitDeps => {
  if (options.deps !== undefined) return options.deps;
  if (defaultDeps === undefined)
    throw new Error('rate limit dependencies are not configured (setDefaultRateLimitDeps)');
  return typeof defaultDeps === 'function' ? defaultDeps() : defaultDeps;
};

const rawSubject = (
  key: RateLimitKey,
  request: Parameters<NonNullable<PlatformMiddleware['before']>>[0],
): string | undefined => {
  if (key === 'sub') return request.context.auth?.sub;
  if (key === 'ip') {
    const http = (request.event.requestContext as { http?: { sourceIp?: string } }).http;
    return http?.sourceIp;
  }
  const body = request.context.input?.body;
  const email =
    typeof body === 'object' && body !== null ? (body as { email?: unknown }).email : undefined;
  return typeof email === 'string' && email !== '' ? email : undefined;
};

/** `SERVICE_UNAVAILABLE` `details.reason` of a fail-closed scope (CL-26). */
export const RATE_LIMIT_STORE_UNAVAILABLE_REASON = 'rate_limit_store_unavailable';
/** `Retry-After` seconds of that 503. */
export const RETRY_AFTER_STORE_UNAVAILABLE = 5;

export interface RateLimitMiddlewareOptions {
  /** Default for the scopes without their own `failOpen`: `true` (default) lets the request through on a store failure. */
  failOpen?: boolean;
}

/**
 * Applies every limit in order. Runs after `validate` (the `email` key reads the validated body) and after
 * `authContext` (the `sub` key). A missing subject (no IP, no email) skips that limit.
 */
export const rateLimit = (
  limits: readonly RateLimitOptions[],
  middlewareOptions: RateLimitMiddlewareOptions = {},
): PlatformMiddleware => ({
  name: 'platform-rate-limit',
  before: async (request) => {
    for (const options of limits) {
      const raw = rawSubject(options.key, request);
      if (raw === undefined) continue;
      let outcome: ConsumeResult;
      try {
        const deps = resolveDeps(options);
        outcome = await consume({
          deps,
          scope: options.scope,
          subjectHash: await deps.subjectHash(options.key, raw),
          limit: options.limit,
          windowSec: options.windowSec,
        });
      } catch (error) {
        if ((options.failOpen ?? middlewareOptions.failOpen ?? true) === false) {
          platformLogger.error('RateLimitStoreUnavailable', {
            scope: options.scope,
            errorName: error instanceof Error ? error.name : 'unknown',
          });
          throw new ServiceUnavailableError({
            details: { reason: RATE_LIMIT_STORE_UNAVAILABLE_REASON },
            cause: error,
          });
        }
        platformLogger.warn('Rate limit check failed, request allowed', {
          scope: options.scope,
          errorName: error instanceof Error ? error.name : 'unknown',
        });
        continue;
      }
      if (!outcome.allowed) {
        platformLogger.info('Rate limit exceeded', { scope: options.scope, limit: options.limit });
        throw new RateLimitedError({ details: { retryAfter: outcome.retryAfter } });
      }
    }
  },
  onError: (request) => {
    // Adds `retry-after` before the platform error handler (outer) builds the generic response.
    const { error } = request;
    if (request.response !== undefined && request.response !== null) return;
    const storeDown =
      error instanceof ServiceUnavailableError &&
      error.details?.reason === RATE_LIMIT_STORE_UNAVAILABLE_REASON;
    if (!(error instanceof RateLimitedError) && !storeDown) return;
    const retryAfter = storeDown
      ? RETRY_AFTER_STORE_UNAVAILABLE
      : Number(error.details?.retryAfter);
    if (!Number.isFinite(retryAfter)) return;
    request.response = errorResponse(error.statusCode, error.toApiError(), {
      correlationId: request.context.correlationId,
      headers: { 'retry-after': String(retryAfter) },
    });
  },
});
