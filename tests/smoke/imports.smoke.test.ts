import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 007 smoke [NFR-009] [NFR-032] (T028): the import routes sit behind the JWT authorizer. `GET /v1/imports` without
// a token answers 401 in the error model. No credentials, no AI call, no Bedrock: the request never reaches the
// handler. Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION. Budget: well under 2 minutes (6 attempts x 10 s max).
const env = loadSmokeEnv();

describe('007 imports smoke (deployed env)', () => {
  it('[NFR-009] GET /v1/imports without a token returns 401 in the error model', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/imports`,
      { method: 'GET' },
      { accept: (r) => r.status === 401 },
    );
    expect(res.status).toBe(401);
    const body: unknown = await res.json();
    const valid =
      ApiErrorSchema.safeParse(body).success || GatewayErrorSchema.safeParse(body).success;
    expect(valid).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
  });
});
