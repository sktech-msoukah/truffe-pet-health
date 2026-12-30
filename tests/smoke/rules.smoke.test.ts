import { PublicRulesSchema } from '@truffe-pet-health/shared/api/rules';
import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 009 smoke [NFR-032] (T036): the public "Rules and sources" route is served without any token (no authorizer, CL-15)
// and answers a valid PublicRules body. The admin rules route and the rabies status route sit behind the JWT authorizer,
// so without a token both answer 401 in the error model before any handler runs. Read-only: no sign-up, no write,
// no Bedrock, no SES. Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION (global setup). Each request is capped by
// fetchWithRetry (10 s per attempt, 6 attempts, 5 s delay): about 85 s at most, under the 2 min budget.
const env = loadSmokeEnv();
const ANY_PET_ID = '00000000000000000000000000';
const UNAUTHORIZED = (r: Response): boolean => r.status === 401;

describe('009 rules smoke (deployed env)', () => {
  it('[FR-168] [NFR-032] GET /v1/public/rules without a token returns 200 and a valid PublicRules body', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/public/rules?lang=en`,
      { method: 'GET' },
      { accept: (r) => r.status === 200 },
    );
    expect(res.status).toBe(200);
    const body: unknown = await res.json();
    expect(PublicRulesSchema.safeParse(body).success).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
  });

  it('[FR-168] [NFR-032] GET /v1/admin/rules without a token returns 401 in the error model', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/admin/rules`,
      { method: 'GET' },
      { accept: UNAUTHORIZED },
    );
    expect(res.status).toBe(401);
    const body: unknown = await res.json();
    const valid =
      ApiErrorSchema.safeParse(body).success || GatewayErrorSchema.safeParse(body).success;
    expect(valid).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
  });

  it('[FR-152] [NFR-032] GET /v1/pets/{petId}/rabies-status without a token returns 401 in the error model', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/pets/${ANY_PET_ID}/rabies-status`,
      { method: 'GET' },
      { accept: UNAUTHORIZED },
    );
    expect(res.status).toBe(401);
    const body: unknown = await res.json();
    const valid =
      ApiErrorSchema.safeParse(body).success || GatewayErrorSchema.safeParse(body).success;
    expect(valid).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
  });
});
