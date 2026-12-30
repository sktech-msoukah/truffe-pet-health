// Correlation id middleware [PFR-015] [NFR-029].
// Contract (openapi.yaml components.headers.CorrelationId): the response carries `x-correlation-id`, which is
// the incoming `x-correlation-id` when it matches `^[A-Za-z0-9_-]{8,64}$`, otherwise the API request id.
// A malformed incoming id is never reflected nor logged (header injection, log forging).
// The id is added to every log line (`correlation_id`) and echoed on success and error responses.
import { randomUUID } from 'node:crypto';
import type { Logger } from '@aws-lambda-powertools/logger';
import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { CORRELATION_ID_HEADER, ok, withStandardHeaders } from '../http.ts';
import type { HttpResult, PlatformMiddleware } from './types.ts';

/** Pattern of the contract header schema. */
export const CORRELATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export type CorrelationIdSource = 'header' | 'requestId' | 'awsRequestId' | 'generated';

export interface ResolvedCorrelationId {
  correlationId: string;
  source: CorrelationIdSource;
  /** True when an incoming `x-correlation-id` was present but malformed (and therefore ignored). */
  rejected: boolean;
}

export const isValidCorrelationId = (value: unknown): value is string =>
  typeof value === 'string' && CORRELATION_ID_PATTERN.test(value);

/** Case-insensitive header lookup (HTTP API lower-cases header names; tests and proxies may not). */
export const readHeader = (
  headers: Readonly<Record<string, string | undefined>> | undefined,
  name: string,
): string | undefined => {
  if (headers === undefined) return undefined;
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers))
    if (key.toLowerCase() === wanted) return value;
  return undefined;
};

/**
 * HTTP API request ids look like `JKJaXmPLvHcESHA=`: the `=` padding is outside the contract pattern, so the
 * id is reduced to its allowed characters (it stays a prefix of `requestId` in the access logs).
 */
const sanitiseRequestId = (requestId: unknown): string | undefined => {
  if (typeof requestId !== 'string') return undefined;
  const cleaned = requestId.replace(/[^A-Za-z0-9_-]/g, '');
  return isValidCorrelationId(cleaned) ? cleaned : undefined;
};

export interface CorrelationIdInput {
  headers?: Readonly<Record<string, string | undefined>>;
  requestContext?: { requestId?: string };
}

/** Contract rules: valid incoming header, else API request id, else Lambda request id, else a UUID. */
export const resolveCorrelationId = (
  event: CorrelationIdInput,
  context?: { awsRequestId?: string },
): ResolvedCorrelationId => {
  const incoming = readHeader(event.headers, CORRELATION_ID_HEADER);
  const rejected = incoming !== undefined && !isValidCorrelationId(incoming);
  if (incoming !== undefined && !rejected)
    return { correlationId: incoming, source: 'header', rejected };
  const requestId = sanitiseRequestId(event.requestContext?.requestId);
  if (requestId !== undefined) return { correlationId: requestId, source: 'requestId', rejected };
  const awsRequestId = context?.awsRequestId;
  if (isValidCorrelationId(awsRequestId))
    return { correlationId: awsRequestId, source: 'awsRequestId', rejected };
  return { correlationId: randomUUID(), source: 'generated', rejected };
};

const isStructured = (response: unknown): response is APIGatewayProxyStructuredResultV2 =>
  typeof response === 'object' &&
  response !== null &&
  typeof (response as { statusCode?: unknown }).statusCode === 'number';

/**
 * Adds the standard headers (`content-type`, `cache-control: no-store`, `x-correlation-id`) to a response.
 * A non-structured result (a plain object or a string) is wrapped as a 200 JSON body.
 */
export const decorateResponse = (
  response: HttpResult | null | undefined,
  correlationId: string | undefined,
  publicRoute = false,
): HttpResult | null | undefined => {
  if (response === undefined || response === null) return response;
  if (isStructured(response)) return withStandardHeaders(response, correlationId, { publicRoute });
  return ok(response, { correlationId });
};

export interface CorrelationIdOptions {
  logger: Logger;
}

export const correlationId = ({ logger }: CorrelationIdOptions): PlatformMiddleware => ({
  name: 'platform-correlation-id',
  before: (request) => {
    const resolved = resolveCorrelationId(request.event, request.context);
    request.context.correlationId = resolved.correlationId;
    logger.setCorrelationId(resolved.correlationId);
    // The rejected value itself is never logged.
    if (resolved.rejected) logger.debug('Ignored malformed x-correlation-id header');
  },
  after: (request) => {
    request.response = decorateResponse(
      request.response,
      request.context.correlationId,
      request.context.publicRoute === true,
    );
  },
  // onError runs in reverse order, after the error handler: adds the header to error responses too.
  onError: (request) => {
    request.response = decorateResponse(
      request.response,
      request.context.correlationId,
      request.context.publicRoute === true,
    );
  },
});
