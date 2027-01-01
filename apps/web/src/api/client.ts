// API client [D13] [FR-007] [FR-011]: bearer from Amplify, `x-correlation-id`, application
// error model `{ code, message }` (message is an i18n key), 401 → refresh once, then sign-in,
// 409 TERMS_ACCEPTANCE_REQUIRED (consents_missing) → consent recovery [FR-003] [CL-19].
import { ApiErrorSchema, type ErrorCode } from '@truffe-pet-health/shared/errors';
import { type ZodType } from 'zod';
import { getAccessToken } from '../auth/session-core.ts';

export const CORRELATION_HEADER = 'x-correlation-id';

/** Error raised for any failed API call. `messageKey` is an i18n key (`errors` namespace). */
export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'NETWORK' | 'UNKNOWN';
  readonly messageKey: string;
  readonly details?: Record<string, unknown>;
  readonly correlationId?: string;
  /** Seconds of the `Retry-After` header (503 / 429), when the server sent a valid one. */
  readonly retryAfterSeconds?: number;

  constructor(init: {
    status: number;
    code: ApiClientError['code'];
    messageKey: string;
    details?: Record<string, unknown>;
    correlationId?: string;
    retryAfterSeconds?: number;
  }) {
    super(init.code);
    this.name = 'ApiClientError';
    this.status = init.status;
    this.code = init.code;
    this.messageKey = init.messageKey;
    if (init.details !== undefined) this.details = init.details;
    if (init.correlationId !== undefined) this.correlationId = init.correlationId;
    if (init.retryAfterSeconds !== undefined) this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

let baseUrl = '';
let unauthorizedHandler: (() => void) | null = null;
let consentsRequiredHandler: (() => void) | null = null;
let acceptancePendingHandler: ((pending: unknown) => void) | null = null;

/** True for `409 TERMS_ACCEPTANCE_REQUIRED` with `details.reason = 'acceptance_pending'` (002 CL-02). */
export function isAcceptancePending(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status === 409 &&
    error.code === 'TERMS_ACCEPTANCE_REQUIRED' &&
    error.details?.reason === 'acceptance_pending'
  );
}

/** Registered by `AuthProvider`: called with `details.pending` when the gate state starts (FR-029). */
export function setAcceptancePendingHandler(handler: ((pending: unknown) => void) | null): void {
  acceptancePendingHandler = handler;
}

/** True for `409 TERMS_ACCEPTANCE_REQUIRED` with `details.reason = 'consents_missing'` (CL-19). */
export function isConsentsMissing(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status === 409 &&
    error.code === 'TERMS_ACCEPTANCE_REQUIRED' &&
    error.details?.reason === 'consents_missing'
  );
}

/** Registered by `AuthProvider`: called when any API call answers consents_missing (CL-19). */
export function setConsentsRequiredHandler(handler: (() => void) | null): void {
  consentsRequiredHandler = handler;
}

/** Fires the registered consents handler (used by the client and by tests). */
export function notifyConsentsRequired(): void {
  consentsRequiredHandler?.();
}

/** Fires the registered unauthorized handler (used by the client and by tests). */
export function notifyUnauthorized(): void {
  unauthorizedHandler?.();
}

/** Sets the API origin from the runtime config (no trailing slash). */
export function setApiBaseUrl(url: string): void {
  baseUrl = url.replace(/\/+$/, '');
}

/** Registered by `AuthProvider`: called when a 401 survives a token refresh. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export interface ApiRequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Validates the success body (shared Zod schema). */
  schema?: ZodType<T>;
  /** Public routes: no bearer, no 401 handling. */
  anonymous?: boolean;
  signal?: AbortSignal;
  /** Extra request headers (for example `if-match`). */
  headers?: Record<string, string>;
  /** Success body is binary (011 summary PDF): resolves a `Blob`, no schema. */
  blob?: boolean;
}

function newCorrelationId(): string {
  return globalThis.crypto.randomUUID();
}

async function send(
  path: string,
  options: ApiRequestOptions<unknown>,
  correlationId: string,
  forceRefresh: boolean,
): Promise<Response> {
  const headers: Record<string, string> = {
    accept: 'application/json',
    [CORRELATION_HEADER]: correlationId,
    ...options.headers,
  };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.anonymous !== true) {
    const token = await getAccessToken(forceRefresh);
    if (token) headers.authorization = `Bearer ${token}`;
  }
  const init: RequestInit = { method: options.method ?? 'GET', headers };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  if (options.signal) init.signal = options.signal;
  try {
    return await fetch(`${baseUrl}${path}`, init);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw new ApiClientError({
      status: 0,
      code: 'NETWORK',
      messageKey: 'network',
      correlationId,
    });
  }
}

/** Maps the `errors.<key>` message of the server to a key of the `errors` namespace. */
function toMessageKey(message: string): string {
  return message.startsWith('errors.') ? message.slice('errors.'.length) : message;
}

/** `Retry-After` as whole seconds (the delta-seconds form only); undefined when absent or invalid. */
function retryAfterOf(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (raw === null || !/^\d{1,5}$/.test(raw.trim())) return undefined;
  return Number(raw.trim());
}

async function toError(response: Response, correlationId: string): Promise<ApiClientError> {
  const id = response.headers.get(CORRELATION_HEADER) ?? correlationId;
  const retryAfter = retryAfterOf(response);
  const retry = retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter };
  let parsed: ReturnType<typeof ApiErrorSchema.safeParse> | undefined;
  try {
    parsed = ApiErrorSchema.safeParse(await response.json());
  } catch {
    parsed = undefined;
  }
  if (parsed?.success) {
    const { code, message, details } = parsed.data;
    return new ApiClientError({
      status: response.status,
      code,
      messageKey: toMessageKey(message),
      ...(details ? { details } : {}),
      ...retry,
      correlationId: id,
    });
  }
  // Gateway-generated errors (authorizer 401, throttling 429) have no application body.
  const fallback =
    response.status === 401
      ? { code: 'UNAUTHORIZED' as const, key: 'unauthorized' }
      : response.status === 429
        ? { code: 'RATE_LIMITED' as const, key: 'rateLimited' }
        : { code: 'UNKNOWN' as const, key: 'unknown' };
  return new ApiClientError({
    status: response.status,
    code: fallback.code,
    messageKey: fallback.key,
    ...retry,
    correlationId: id,
  });
}

/** Typed request. Throws `ApiClientError` on any failure. */
export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions<T> = {},
): Promise<T> {
  const correlationId = newCorrelationId();
  let response = await send(path, options, correlationId, false);
  if (response.status === 401 && options.anonymous !== true) {
    // One retry with a forced token refresh; still 401 → back to sign-in (FR-011).
    response = await send(path, options, correlationId, true);
    if (response.status === 401) {
      notifyUnauthorized();
    }
  }
  if (!response.ok) {
    const error = await toError(response, correlationId);
    if (isConsentsMissing(error)) notifyConsentsRequired();
    else if (isAcceptancePending(error)) acceptancePendingHandler?.(error.details?.pending);
    throw error;
  }
  if (response.status === 204) return undefined as T;
  if (options.blob === true) return (await response.blob()) as T;
  const json: unknown = await response.json();
  return options.schema ? options.schema.parse(json) : (json as T);
}
