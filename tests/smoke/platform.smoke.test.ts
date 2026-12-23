import { HealthResponseSchema } from '@truffe-pet-health/shared/api/health';
import { RuntimeConfigSchema } from '@truffe-pet-health/shared/config/runtime-config';
import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import {
  fetchWithRetry,
  isHtml,
  isHttpsRedirect,
  isNoStore,
  securityHeaderViolations,
} from '../support/smoke-http.ts';

// Post-deploy smoke suite [PFR-026]; requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION (global setup).
const env = loadSmokeEnv();
const is200 = (r: Response): boolean => r.status === 200;

describe('platform smoke (deployed env)', () => {
  it('[PLT-04] [PFR-013] [NFR-005] GET /v1/health returns 200, a valid HealthResponse and a correlation id', async () => {
    const res = await fetchWithRetry(`${env.apiUrl}/v1/health`, {}, { accept: is200 });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-correlation-id')).toBeTruthy();
    const body: unknown = await res.json();
    expect(HealthResponseSchema.parse(body).service).toBe('truffe-pet-health');
  });

  it('[PLT-04] [NFR-009] GET /v1/platform/whoami without a token returns 401 in the error model', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/platform/whoami`,
      {},
      { accept: (r) => r.status === 401 },
    );
    expect(res.status).toBe(401);
    const body: unknown = await res.json();
    // The API Gateway authorizer 401 is `{ message }`; an application 401 is `{ code, message }`.
    const valid =
      ApiErrorSchema.safeParse(body).success || GatewayErrorSchema.safeParse(body).success;
    expect(valid).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
  });

  it.each(['/', '/app/dashboard', '/admin'])(
    '[PLT-03] [PFR-017] GET %s returns the shell as 200 HTML',
    async (path) => {
      const res = await fetchWithRetry(`${env.webUrl}${path}`, {}, { accept: is200 });
      expect(res.status).toBe(200);
      expect(isHtml(res)).toBe(true);
      expect(await res.text()).toMatch(/<html/i);
    },
  );

  it('[PLT-03] [PFR-026] /config.json validates against RuntimeConfigSchema and is served no-store', async () => {
    const res = await fetchWithRetry(`${env.webUrl}/config.json`, {}, { accept: is200 });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type') ?? '').toContain('json');
    expect(isNoStore(res.headers)).toBe(true);
    const body: unknown = await res.json();
    const config = RuntimeConfigSchema.parse(body);
    expect(config.webUrl).toBe(env.webUrl);
    expect(config.apiBaseUrl).toBe(env.apiUrl);
  });

  it.each(['/', '/app/dashboard', '/admin', '/config.json'])(
    '[PLT-03] [NFR-009] %s carries the security headers of scenario 2',
    async (path) => {
      const res = await fetchWithRetry(`${env.webUrl}${path}`, {}, { accept: is200 });
      expect(res.status).toBe(200);
      expect(securityHeaderViolations(res.headers)).toEqual([]);
    },
  );

  it('[PLT-03] [NFR-009] plain HTTP is redirected to HTTPS', async () => {
    const httpUrl = env.webUrl.replace(/^https:/, 'http:');
    expect(httpUrl.startsWith('http://')).toBe(true);
    const res = await fetchWithRetry(
      `${httpUrl}/`,
      {},
      { accept: (r) => r.status >= 300 && r.status < 400 },
    );
    expect(isHttpsRedirect(res)).toBe(true);
  });

  it('[FR-001] [NFR-011] POST /v1/auth/sign-up with an invalid body returns 400 VALIDATION_FAILED and creates nothing', async () => {
    // Body is invalid by schema (required fields missing), so the handler rejects before any Cognito call.
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/auth/sign-up`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
      { accept: (r) => r.status === 400 },
    );
    expect(res.status).toBe(400);
    const body: unknown = await res.json();
    expect(ApiErrorSchema.parse(body).code).toBe('VALIDATION_FAILED');
  });

  it('[FR-007] [NFR-009] GET /v1/me/session without a token returns 401 in the error model', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/me/session`,
      {},
      { accept: (r) => r.status === 401 },
    );
    expect(res.status).toBe(401);
    const body: unknown = await res.json();
    const valid =
      ApiErrorSchema.safeParse(body).success || GatewayErrorSchema.safeParse(body).success;
    expect(valid).toBe(true);
  });
});

// 002 smoke additions [NFR-009]: the 22 routes added by 002 (api-account and api-admin) sit behind the JWT
// authorizer, so each one must answer 401 without a token. The changed GET /v1/me/session is covered above.
// `/v1/admin/me` with a non-staff token is out of scope here (acceptance suite, T053).
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NEW_ROUTES_002: readonly (readonly [string, string])[] = [
  ['GET', '/v1/me/preferences'],
  ['PUT', '/v1/me/preferences'],
  ['POST', '/v1/me/email-change'],
  ['POST', '/v1/me/email-change/verify'],
  ['POST', '/v1/me/exports'],
  ['GET', '/v1/me/exports'],
  ['GET', `/v1/me/exports/${UNKNOWN_ID}`],
  ['GET', `/v1/me/exports/${UNKNOWN_ID}/download`],
  ['POST', '/v1/me/deletion'],
  ['POST', '/v1/me/acceptances'],
  ['GET', '/v1/admin/me'],
  ['POST', '/v1/admin/users/search'],
  ['GET', `/v1/admin/users/${UNKNOWN_ID}`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/disable`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/enable`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/resend-verification`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/quota-reset`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/suppression-clear`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/mfa-reset`],
  ['POST', `/v1/admin/users/${UNKNOWN_ID}/deletion`],
  ['PUT', `/v1/admin/users/${UNKNOWN_ID}/roles`],
  ['GET', '/v1/admin/audit'],
];

describe('002 account and back-office smoke (deployed env)', () => {
  it.each(NEW_ROUTES_002)(
    '[NFR-009] %s %s without a token returns 401 in the error model',
    async (method, path) => {
      const res = await fetchWithRetry(
        `${env.apiUrl}${path}`,
        { method },
        { accept: (r) => r.status === 401 },
      );
      expect(res.status).toBe(401);
      const body: unknown = await res.json();
      const valid =
        ApiErrorSchema.safeParse(body).success || GatewayErrorSchema.safeParse(body).success;
      expect(valid).toBe(true);
      expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
    },
  );
});
