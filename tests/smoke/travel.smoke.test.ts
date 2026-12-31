import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import {
  TRAVEL_CHECKS_PATH,
  TRAVEL_COVERAGE_PATH,
  TRAVEL_PLANS_PATH,
} from '../../services/api/src/travel/paths.ts';
import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 010 smoke [NFR-032] (T031): three travel routes of the api-travel Lambda sit behind the global Cognito JWT authorizer
// (openapi `security: cognitoJwt`), so without a token each answers 401 in the error model before any handler runs.
// Read-only: no sign-up, no write, no Bedrock, no SES. Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION (global setup,
// which fails fast when they are missing, as the other smoke suites do). Each request is capped by fetchWithRetry.
const env = loadSmokeEnv();
const UNAUTHORIZED = (r: Response): boolean => r.status === 401;

const UNAUTHENTICATED_TRAVEL_ROUTES: readonly (readonly [string, string])[] = [
  ['GET', TRAVEL_COVERAGE_PATH],
  ['GET', TRAVEL_PLANS_PATH],
  ['POST', TRAVEL_CHECKS_PATH],
];

describe('010 travel smoke (deployed env)', () => {
  it.each(UNAUTHENTICATED_TRAVEL_ROUTES)(
    '[NFR-032] %s %s without a token returns 401 in the error model',
    async (method, path) => {
      const res = await fetchWithRetry(
        `${env.apiUrl}${path}`,
        { method },
        { accept: UNAUTHORIZED },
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
