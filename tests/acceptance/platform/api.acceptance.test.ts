import { HealthResponseSchema } from '@truffe-pet-health/shared/api/health';
import { WhoAmIResponseSchema } from '@truffe-pet-health/shared/api/whoami';
import { GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadAcceptanceEnv } from '../../support/env.ts';
import { fetchWithRetry, isNoStore } from '../../support/smoke-http.ts';

/**
 * [PLT-04] [PFR-013] [NFR-005] [NFR-009] API acceptance against the deployed dev API.
 * Opt-in: loadAcceptanceEnv() throws MissingEnvError unless RUN_ACCEPTANCE=1 and the smoke variables
 * (SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION) are set. Optional: ACCEPTANCE_ACCESS_TOKEN (Cognito access
 * token of the web client) enables the authenticated whoami check.
 */
const { apiUrl, webUrl } = loadAcceptanceEnv();
const accessToken = process.env.ACCEPTANCE_ACCESS_TOKEN?.trim() ?? '';
const hasToken = accessToken !== '';
const CORRELATION_ID = /^[A-Za-z0-9_-]{8,64}$/;
const DENIED_ORIGIN = 'https://not-allowed.example.invalid';
const webOrigin = new URL(webUrl).origin;

if (!hasToken) {
  console.warn(
    '[PLT-04] authenticated whoami check skipped: set ACCEPTANCE_ACCESS_TOKEN (exercised from slice 001).',
  );
}

const get = (path: string, headers: Record<string, string> = {}): Promise<Response> =>
  fetchWithRetry(`${apiUrl}${path}`, { headers }, { attempts: 3, delayMs: 3_000 });

const preflight = (origin: string, path: string): Promise<Response> =>
  fetchWithRetry(
    `${apiUrl}${path}`,
    {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization,content-type',
      },
    },
    { attempts: 3, delayMs: 3_000 },
  );

describe('[PLT-04] [PFR-013] GET /v1/health (public)', () => {
  it('[PLT-04] returns 200 with the HealthResponse document, no-store and a correlation id', async () => {
    const res = await get('/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('application/json');
    expect(isNoStore(res.headers)).toBe(true);
    expect(res.headers.get('x-correlation-id') ?? '').toMatch(CORRELATION_ID);
    const parsed = HealthResponseSchema.safeParse(await res.json());
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    expect(parsed.data?.service).toBe('truffe-pet-health');
  });

  it('[NFR-005] echoes a valid incoming x-correlation-id', async () => {
    const id = `acceptance-${Date.now()}`;
    const res = await get('/v1/health', { 'x-correlation-id': id });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-correlation-id')).toBe(id);
  });
});

describe('[PLT-04] [PFR-013] [NFR-009] GET /v1/platform/whoami (JWT required)', () => {
  it('[NFR-009] returns 401 without a token, with a gateway error body', async () => {
    const res = await get('/v1/platform/whoami');
    expect(res.status).toBe(401);
    expect(GatewayErrorSchema.safeParse(await res.json()).success).toBe(true);
  });

  it('[NFR-009] returns 401 with a malformed bearer token', async () => {
    const res = await get('/v1/platform/whoami', { authorization: 'Bearer not-a-jwt' });
    expect(res.status).toBe(401);
  });

  it('[NFR-009] returns 401 with a non-bearer authorization scheme', async () => {
    const res = await get('/v1/platform/whoami', { authorization: 'Basic dXNlcjpwYXNz' });
    expect(res.status).toBe(401);
  });

  it.skipIf(!hasToken)(
    '[PLT-04] returns 200 with { sub, groups, tokenUse: access } for a valid access token',
    async () => {
      const res = await get('/v1/platform/whoami', { authorization: `Bearer ${accessToken}` });
      expect(res.status).toBe(200);
      expect(isNoStore(res.headers)).toBe(true);
      expect(res.headers.get('x-correlation-id') ?? '').toMatch(CORRELATION_ID);
      const parsed = WhoAmIResponseSchema.safeParse(await res.json());
      expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
      expect(parsed.data?.tokenUse).toBe('access');
    },
  );
});

describe('[PLT-04] [PFR-013] CORS preflight', () => {
  for (const path of ['/v1/health', '/v1/platform/whoami']) {
    it(`[PLT-04] ${path}: allowed origin (web origin) is echoed`, async () => {
      const res = await preflight(webOrigin, path);
      expect(res.status).toBeLessThan(300);
      expect(res.headers.get('access-control-allow-origin')).toBe(webOrigin);
      expect(res.headers.get('access-control-allow-methods') ?? '').toContain('GET');
      expect(res.headers.get('access-control-allow-credentials')).not.toBe('true');
    });

    it(`[PLT-04] ${path}: origin outside the allow-list gets no Access-Control-Allow-Origin`, async () => {
      const res = await preflight(DENIED_ORIGIN, path);
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    });
  }

  it('[PLT-04] a denied origin never receives a wildcard on a simple request either', async () => {
    const res = await get('/v1/health', { origin: DENIED_ORIGIN });
    expect(res.headers.get('access-control-allow-origin')).not.toBe('*');
    expect(res.headers.get('access-control-allow-origin')).not.toBe(DENIED_ORIGIN);
  });
});
