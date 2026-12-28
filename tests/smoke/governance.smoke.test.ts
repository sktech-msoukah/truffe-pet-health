import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 008 smoke [NFR-032] (T026): the two new user-facing routes sit behind the JWT authorizer. Without a token both answer
// 401 in the error model, so the request never reaches a handler: no import is created, no feedback is stored, no AI
// call and no Bedrock. The POST carries an empty JSON body and no Idempotency-Key, which makes it harmless and
// idempotent (the authorizer rejects it before the body is read). Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION.
// Budget: well under 2 minutes (6 attempts x 10 s timeout + 5 s delay, about 80 s at most per request).
const env = loadSmokeEnv();

const UNAUTHORIZED = (r: Response): boolean => r.status === 401;

describe('008 governance smoke (deployed env)', () => {
  it('[FR-148] [NFR-032] GET /v1/me/import-allowance without a token returns 401 in the error model', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/me/import-allowance`,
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

  it('[US-072] [FR-211] [NFR-032] POST /v1/feedback without a token returns 401 and stores nothing', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/feedback`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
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
