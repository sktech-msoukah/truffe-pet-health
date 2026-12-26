import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 006 smoke [NFR-009] [NFR-032] (T023): the documents list and the contacts list (api-documents, api-contacts)
// sit behind the JWT authorizer, so a call without a token gets 401 in the error model. No Cognito user is used
// and nothing is written. Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION (global setup). Each call is capped
// by fetchWithRetry (10 s per attempt, 6 attempts), well under the 2 min per smoke step.
const env = loadSmokeEnv();

const UNAUTHENTICATED_ROUTES_006: readonly (readonly [string, string])[] = [
  ['GET', '/v1/documents'],
  ['GET', '/v1/contacts'],
];

describe('006 documents and vet contacts smoke (deployed env)', () => {
  it.each(UNAUTHENTICATED_ROUTES_006)(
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
