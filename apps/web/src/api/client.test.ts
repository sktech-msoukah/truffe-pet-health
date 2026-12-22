import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

const auth = vi.hoisted(() => ({ getAccessToken: vi.fn() }));
vi.mock('../auth/session-core.ts', () => auth);

import {
  ApiClientError,
  apiRequest,
  isAcceptancePending,
  isConsentsMissing,
  setAcceptancePendingHandler,
  setApiBaseUrl,
  setConsentsRequiredHandler,
  setUnauthorizedHandler,
} from './client.ts';

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  auth.getAccessToken.mockReset();
  auth.getAccessToken.mockResolvedValue('tok');
  setApiBaseUrl('https://api.example.com/');
});
afterEach(() => {
  setUnauthorizedHandler(null);
  setConsentsRequiredHandler(null);
  vi.unstubAllGlobals();
});

describe('apiRequest', () => {
  it('[FR-011] [US-003] sends the bearer and a correlation id, and validates the body', async () => {
    fetchMock.mockResolvedValue(json(200, { ok: true }));
    const result = await apiRequest('/v1/x', { schema: z.object({ ok: z.boolean() }) });
    expect(result).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://api.example.com/v1/x');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    expect(headers.authorization).toBe('Bearer tok');
    expect(headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('[US-003] sends JSON bodies and skips the bearer for anonymous calls', async () => {
    fetchMock.mockResolvedValue(json(202, { status: 'x' }));
    await apiRequest('/v1/auth/sign-up', { method: 'POST', body: { a: 1 }, anonymous: true });
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.body).toBe('{"a":1}');
    expect((init?.headers as Record<string, string>).authorization).toBeUndefined();
    expect(auth.getAccessToken).not.toHaveBeenCalled();
  });

  it('[US-003] maps { code, message } to an ApiClientError with an i18n key', async () => {
    fetchMock.mockResolvedValue(
      json(
        429,
        { code: 'RATE_LIMITED', message: 'errors.rateLimited' },
        { 'x-correlation-id': 'c1' },
      ),
    );
    const error = await apiRequest('/v1/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      messageKey: 'rateLimited',
      correlationId: 'c1',
    });
  });

  it('[US-003] maps gateway errors and network failures', async () => {
    fetchMock.mockResolvedValueOnce(json(500, { message: 'boom' }));
    await expect(apiRequest('/v1/x')).rejects.toMatchObject({ code: 'UNKNOWN' });
    fetchMock.mockRejectedValueOnce(new TypeError('failed'));
    await expect(apiRequest('/v1/x')).rejects.toMatchObject({
      code: 'NETWORK',
      messageKey: 'network',
    });
  });

  it('[FR-011] retries once with a refreshed token on 401', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    fetchMock.mockResolvedValueOnce(json(401, { message: 'Unauthorized' }));
    fetchMock.mockResolvedValueOnce(json(200, { ok: 1 }));
    await expect(apiRequest('/v1/x')).resolves.toEqual({ ok: 1 });
    expect(auth.getAccessToken).toHaveBeenNthCalledWith(1, false);
    expect(auth.getAccessToken).toHaveBeenNthCalledWith(2, true);
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('[FR-011] [US-003] a 401 after refresh signs the user out (sign-in redirect)', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    fetchMock.mockResolvedValue(json(401, { message: 'Unauthorized' }));
    await expect(apiRequest('/v1/x')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      messageKey: 'unauthorized',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});

describe('apiRequest consent recovery', () => {
  it('[FR-003] [US-002] 409 TERMS_ACCEPTANCE_REQUIRED consents_missing notifies the handler and throws a typed error', async () => {
    const handler = vi.fn();
    setConsentsRequiredHandler(handler);
    fetchMock.mockResolvedValue(
      json(409, {
        code: 'TERMS_ACCEPTANCE_REQUIRED',
        message: 'errors.termsAcceptanceRequired',
        details: { reason: 'consents_missing' },
      }),
    );
    const error = await apiRequest('/v1/me/session').catch((e: unknown) => e);
    expect(isConsentsMissing(error)).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('[FR-003] other 409 errors do not trigger consent recovery', async () => {
    const handler = vi.fn();
    setConsentsRequiredHandler(handler);
    fetchMock.mockResolvedValue(
      json(409, {
        code: 'TERMS_ACCEPTANCE_REQUIRED',
        message: 'errors.termsAcceptanceRequired',
        details: { reason: 'other' },
      }),
    );
    const error = await apiRequest('/v1/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(isConsentsMissing(error)).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('acceptance gate', () => {
  it('[FR-029] [US-013] 409 TERMS_ACCEPTANCE_REQUIRED acceptance_pending calls the handler with the pending list', async () => {
    const handler = vi.fn();
    const consents = vi.fn();
    setAcceptancePendingHandler(handler);
    setConsentsRequiredHandler(consents);
    const pending = [{ docType: 'terms', seq: 2 }];
    fetchMock.mockResolvedValue(
      json(409, {
        code: 'TERMS_ACCEPTANCE_REQUIRED',
        message: 'errors.termsAcceptanceRequired',
        details: { reason: 'acceptance_pending', pending },
      }),
    );
    const error = await apiRequest('/v1/x').catch((e: unknown) => e);
    expect(isAcceptancePending(error)).toBe(true);
    expect(isConsentsMissing(error)).toBe(false);
    expect(handler).toHaveBeenCalledWith(pending);
    expect(consents).not.toHaveBeenCalled();
    setAcceptancePendingHandler(null);
  });

  it('[FR-016] [US-008] custom headers such as if-match are sent', async () => {
    fetchMock.mockResolvedValue(json(200, {}));
    await apiRequest('/v1/me/preferences', {
      method: 'PUT',
      body: {},
      headers: { 'if-match': '"v2"' },
    });
    const init = fetchMock.mock.calls[0]?.[1];
    expect((init?.headers as Record<string, string>)['if-match']).toBe('"v2"');
  });
});
