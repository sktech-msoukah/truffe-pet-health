import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { METRICS_PATH } from '../../services/api/src/admin/handler.ts';
import { SUMMARY_PATH } from '../../services/api/src/reports/handler.ts';
import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 011 smoke [NFR-032] (T032): the two launch routes added by 011 (the pet summary PDF of api-reports and the admin
// metrics route of api-admin) sit behind the global Cognito JWT authorizer (openapi `security: cognitoJwt`), so without
// a token each answers 401 in the error model before any handler runs. Read-only: no sign-up, no write, no Bedrock,
// no SES. Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION (global setup, which fails fast when they are missing).
// Without those variables (local run) the suite skips instead of failing. The whole suite stays under 2 minutes.
const SMOKE_ENV_READY = ['SMOKE_API_URL', 'SMOKE_WEB_URL', 'AWS_REGION'].every(
  (name) => (process.env[name] ?? '').trim() !== '',
);
const UNAUTHORIZED = (r: Response): boolean => r.status === 401;
// A syntactically valid placeholder: the authorizer rejects the request before the pet is looked up.
const PLACEHOLDER_PET_ID = '00000000-0000-4000-8000-000000000000';

const UNAUTHENTICATED_LAUNCH_ROUTES: readonly (readonly [string, string])[] = [
  ['POST', SUMMARY_PATH.replace('{petId}', PLACEHOLDER_PET_ID)],
  ['GET', METRICS_PATH],
];

describe.skipIf(!SMOKE_ENV_READY)('011 launch smoke (deployed env)', () => {
  const env = SMOKE_ENV_READY ? loadSmokeEnv() : undefined;

  it.each(UNAUTHENTICATED_LAUNCH_ROUTES)(
    '[NFR-032] %s %s without a token returns 401 in the error model',
    async (method, path) => {
      const res = await fetchWithRetry(
        `${env?.apiUrl ?? ''}${path}`,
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
