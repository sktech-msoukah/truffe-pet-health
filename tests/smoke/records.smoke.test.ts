import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 005 smoke [NFR-002] [NFR-032] (T026): the dashboard route (api-reminders) and the records routes (api-records)
// sit behind the JWT authorizer, so a call without a token gets 401 in the error model. No Cognito user is used
// and nothing is written. Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION (global setup). Each call is capped
// by fetchWithRetry (10 s per attempt, 6 attempts), well under the 2 min per smoke step.
const env = loadSmokeEnv();
const ANY_PET_ID = '00000000000000000000000000';
const ANY_RECORD_ID = '00000000000000000000000000';

const UNAUTHENTICATED_ROUTES_005: readonly (readonly [string, string])[] = [
  ['GET', '/v1/dashboard'],
  ['GET', `/v1/pets/${ANY_PET_ID}/records`],
  ['POST', `/v1/pets/${ANY_PET_ID}/records`],
  ['GET', `/v1/pets/${ANY_PET_ID}/records/${ANY_RECORD_ID}`],
  ['GET', `/v1/pets/${ANY_PET_ID}/health-status`],
];

describe('005 dashboard and health records smoke (deployed env)', () => {
  it.each(UNAUTHENTICATED_ROUTES_005)(
    '[NFR-009] [NFR-032] %s %s without a token returns 401 in the error model',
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
