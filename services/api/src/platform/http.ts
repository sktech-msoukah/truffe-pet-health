// JSON response helpers of the API Lambdas [PFR-015] [NFR-029].
// Every application response is JSON, never cached (`cache-control: no-store`, contract headers) and echoes
// the request correlation id in `x-correlation-id`. CORS headers are set by API Gateway, not here.
import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { ApiError } from '@truffe-pet-health/shared/errors';
import type { z } from 'zod';
import { InternalError, toApiError } from './errors.ts';

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const JSON_CONTENT_TYPE = 'application/json';
export const NO_STORE = 'no-store';
export const NOSNIFF = 'nosniff';
export const PDF_CONTENT_TYPE = 'application/pdf';

export type HttpHeaders = Record<string, string>;

export interface ResponseOptions {
  /** Request correlation id, echoed in `x-correlation-id` (set by the correlation-id middleware). */
  correlationId?: string | undefined;
  /** Extra headers (for example `etag`). They cannot override `content-type` or `cache-control`. */
  headers?: HttpHeaders;
}

export type HttpResponse = APIGatewayProxyStructuredResultV2 & {
  statusCode: number;
  headers: HttpHeaders;
};

/**
 * Headers present on every application response. `x-content-type-options: nosniff` (ASVS 14.4.4, S-2) stops browsers
 * from sniffing a JSON, error or PDF body into another content type.
 */
export const baseHeaders = (correlationId?: string): HttpHeaders => {
  const headers: HttpHeaders = {
    'content-type': JSON_CONTENT_TYPE,
    'cache-control': NO_STORE,
    'x-content-type-options': NOSNIFF,
  };
  if (correlationId !== undefined && correlationId !== '')
    headers[CORRELATION_ID_HEADER] = correlationId;
  return headers;
};

const buildHeaders = (options: ResponseOptions): HttpHeaders => {
  const extra: HttpHeaders = {};
  for (const [name, value] of Object.entries(options.headers ?? {}))
    extra[name.toLowerCase()] = value;
  return { ...extra, ...baseHeaders(options.correlationId) };
};

/** JSON response with any status. `undefined` body → empty body (for 204). */
export const json = (
  statusCode: number,
  body: unknown,
  options: ResponseOptions = {},
): HttpResponse => {
  const response: HttpResponse = { statusCode, headers: buildHeaders(options) };
  if (body !== undefined) response.body = JSON.stringify(body);
  return response;
};

export const ok = (body: unknown, options?: ResponseOptions): HttpResponse =>
  json(200, body, options);

export const created = (body: unknown, options?: ResponseOptions): HttpResponse =>
  json(201, body, options);

export const noContent = (options?: ResponseOptions): HttpResponse => json(204, undefined, options);

/** Error response with an `ApiError` body. */
export const errorResponse = (
  statusCode: number,
  body: ApiError,
  options?: ResponseOptions,
): HttpResponse => json(statusCode, body, options);

/** Error response for any thrown value (see `toApiError`): no stack trace, no internal message. */
export const fromError = (err: unknown, options?: ResponseOptions): HttpResponse => {
  const { statusCode, body } = toApiError(err);
  return errorResponse(statusCode, body, options);
};

/** Longest public cache a route may set (seconds, one hour). */
export const PUBLIC_CACHE_MAX_SECONDS = 3600;

/**
 * The only cache policy a route may set itself: a public, time-limited one (`public, max-age=N`, N <= 3600, 009
 * `GET /v1/public/rules`), and only on a route declared `public: true`. Any other `cache-control` is replaced by `no-store`.
 */
export const PUBLIC_CACHE_CONTROL_PATTERN = /^public, max-age=(\d{1,4})$/;

/**
 * A private, time-limited policy (`private, max-age=N`, N <= 3600), allowed on authenticated routes only (010 coverage,
 * `private, max-age=300`: the browser may reuse the response, a shared cache never).
 */
export const PRIVATE_CACHE_CONTROL_PATTERN = /^private, max-age=(\d{1,4})$/;

const isPrivateCache = (value: string | undefined): value is string => {
  const match = value === undefined ? null : PRIVATE_CACHE_CONTROL_PATTERN.exec(value);
  return match !== null && Number(match[1]) <= PUBLIC_CACHE_MAX_SECONDS;
};

const isPublicCache = (value: string | undefined): value is string => {
  const match = value === undefined ? null : PUBLIC_CACHE_CONTROL_PATTERN.exec(value);
  return match !== null && Number(match[1]) <= PUBLIC_CACHE_MAX_SECONDS;
};

/** Returns a copy of `response` with the standard headers and the correlation id (used by middleware). */
export const withStandardHeaders = (
  response: APIGatewayProxyStructuredResultV2,
  correlationId?: string,
  options: { publicRoute?: boolean } = {},
): HttpResponse => {
  const headers: HttpHeaders = {};
  for (const [name, value] of Object.entries(response.headers ?? {}))
    headers[name.toLowerCase()] = String(value);
  const base = baseHeaders(correlationId);
  const cacheControl = headers['cache-control'];
  if (options.publicRoute === true && isPublicCache(cacheControl)) {
    base['cache-control'] = cacheControl;
  } else if (options.publicRoute !== true && isPrivateCache(cacheControl)) {
    base['cache-control'] = cacheControl;
  }
  // 011 summary PDF: the only binary response (200, base64); every other content type stays JSON.
  if (
    response.isBase64Encoded === true &&
    (response.statusCode ?? 200) === 200 &&
    headers['content-type'] === PDF_CONTENT_TYPE
  )
    base['content-type'] = PDF_CONTENT_TYPE;
  return {
    ...response,
    statusCode: response.statusCode ?? 200,
    headers: { ...headers, ...base },
  };
};

/**
 * Parses a response body with its shared Zod schema (packages/shared, mirror of the contract). A body that does
 * not match is a server bug: `InternalError` (500 `INTERNAL_ERROR`); only the issue paths and codes reach the
 * logs (through `cause`), never the values.
 */
export const parseResponseBody = <T>(schema: z.ZodType<T>, body: unknown): T => {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
  throw new InternalError({
    cause: new Error(`response failed schema validation (${issues.join(', ')})`),
  });
};

/** 200 response whose body is validated with its shared schema first (see `parseResponseBody`). */
export const okValidated = <T>(
  schema: z.ZodType<T>,
  body: unknown,
  options?: ResponseOptions,
): HttpResponse => ok(parseResponseBody(schema, body), options);
