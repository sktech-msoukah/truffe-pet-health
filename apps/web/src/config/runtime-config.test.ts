import { describe, expect, it, vi } from 'vitest';
import { loadRuntimeConfig, parseRuntimeConfig, RUNTIME_CONFIG_PATH } from './runtime-config.ts';

const VALID_CONFIG = {
  env: 'dev',
  region: 'eu-west-1',
  apiBaseUrl: 'https://abc123.execute-api.eu-west-1.amazonaws.com',
  webUrl: 'https://d111111abcdef8.cloudfront.net',
  cognito: {
    userPoolId: 'eu-west-1_AbCdEf123',
    userPoolClientId: '1example23456789abcdefghij',
  },
  appVersion: 'local',
} as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function mockFetch(impl: () => Promise<Response>): ReturnType<typeof vi.fn<typeof fetch>> {
  return vi.fn<typeof fetch>(impl);
}

describe('runtime config loader', () => {
  it('[PLT-03] [PFR-020] [NFR-013] returns the typed config for a valid /config.json', async () => {
    const fetchImpl = mockFetch(() => Promise.resolve(jsonResponse(VALID_CONFIG)));

    const result = await loadRuntimeConfig({ fetchImpl });

    expect(result).toEqual({ ok: true, config: VALID_CONFIG });
    expect(fetchImpl).toHaveBeenCalledWith(RUNTIME_CONFIG_PATH, expect.any(Object));
  });

  it('[PLT-03] [PFR-020] fetches /config.json with cache no-cache', async () => {
    const fetchImpl = mockFetch(() => Promise.resolve(jsonResponse(VALID_CONFIG)));

    await loadRuntimeConfig({ fetchImpl });

    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init).toMatchObject({ method: 'GET', cache: 'no-cache' });
  });

  it('[PLT-03] [PFR-020] [NFR-013] rejects an unknown key such as clientSecret', async () => {
    const withSecret = {
      ...VALID_CONFIG,
      cognito: { ...VALID_CONFIG.cognito, clientSecret: 'shh' },
    };
    const fetchImpl = mockFetch(() => Promise.resolve(jsonResponse(withSecret)));

    const result = await loadRuntimeConfig({ fetchImpl });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('invalid-config');
    expect(result.error.issues).toContain('cognito.clientSecret');
    expect(JSON.stringify(result.error)).not.toContain('shh');
  });

  it('[PLT-03] [PFR-020] [NFR-013] rejects an unknown top-level key', () => {
    const result = parseRuntimeConfig({ ...VALID_CONFIG, apiKey: 'x' });

    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'invalid-config', issues: ['apiKey'] },
    });
  });

  it('[PLT-03] [PFR-020] rejects a config with a missing or malformed field', () => {
    const { cognito: _cognito, ...missing } = VALID_CONFIG;
    expect(parseRuntimeConfig(missing)).toMatchObject({
      ok: false,
      error: { issues: ['cognito'] },
    });
    expect(parseRuntimeConfig({ ...VALID_CONFIG, apiBaseUrl: 'http://api.example.com' }).ok).toBe(
      false,
    );
  });

  it('[PLT-03] [PFR-020] returns a network error when the request fails', async () => {
    const fetchImpl = mockFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    const result = await loadRuntimeConfig({ fetchImpl });

    expect(result).toEqual({
      ok: false,
      error: { kind: 'network', message: 'Request failed: Failed to fetch' },
    });
  });

  it('[PLT-03] [PFR-020] returns a network error when the request times out', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    const result = await loadRuntimeConfig({ fetchImpl, timeoutMs: 5 });

    expect(result).toMatchObject({ ok: false, error: { kind: 'network' } });
  });

  it.each([404, 403, 500])(
    '[PLT-03] [PFR-020] returns an http error for a non-200 response (%i)',
    async (status) => {
      const fetchImpl = mockFetch(() => Promise.resolve(new Response('nope', { status })));

      const result = await loadRuntimeConfig({ fetchImpl });

      expect(result).toMatchObject({ ok: false, error: { kind: 'http', status } });
    },
  );

  it('[PLT-03] [PFR-020] returns an invalid-json error for a non-JSON body', async () => {
    const fetchImpl = mockFetch(() =>
      Promise.resolve(new Response('<!doctype html><html></html>', { status: 200 })),
    );

    const result = await loadRuntimeConfig({ fetchImpl });

    expect(result).toMatchObject({ ok: false, error: { kind: 'invalid-json' } });
  });
});
