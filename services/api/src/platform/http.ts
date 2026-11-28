// JSON response helpers of the API Lambdas [PFR-015] [NFR-029].
// Every application response is JSON, never cached (`cache-control: no-store`, contract headers) and echoes
// the request correlation id in `x-correlation-id`. CORS headers are set by API Gateway, not here.
import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { ApiError } from '@truffe-pet-health/shared/errors';
import { toApiError } from './errors.ts';

export const CORRELATION_ID_HEADER = 'x-correlation-id';
export const JSON_CONTENT_TYPE = 'application/json';
export const NO_STORE = 'no-store';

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

/** Headers present on every application response. */
export const baseHeaders = (correlationId?: string): HttpHeaders => {
  const headers: HttpHeaders = { 'content-type': JSON_CONTENT_TYPE, 'cache-control': NO_STORE };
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

/** Returns a copy of `response` with the standard headers and the correlation id (used by middleware). */
export const withStandardHeaders = (
  response: APIGatewayProxyStructuredResultV2,
  correlationId?: string,
): HttpResponse => {
  const headers: HttpHeaders = {};
  for (const [name, value] of Object.entries(response.headers ?? {}))
    headers[name.toLowerCase()] = String(value);
  return {
    ...response,
    statusCode: response.statusCode ?? 200,
    headers: { ...headers, ...baseHeaders(correlationId) },
  };
};
