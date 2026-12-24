import { ApiErrorSchema, GatewayErrorSchema } from '@truffe-pet-health/shared/errors';
import { describe, expect, it } from 'vitest';

import { loadSmokeEnv } from '../support/env.ts';
import { fetchWithRetry } from '../support/smoke-http.ts';

// 004 smoke additions [NFR-009] [NFR-032] (T031): the 18 authenticated routes of reminders, calendar and the
// notification centre sit behind the JWT authorizer (401 without a token); the public unsubscribe route rejects
// a malformed token with 400 and writes nothing. The async path (sweep probe, ses-events, schedule) is checked by
// deploy.yml with the AWS CLI (it needs credentials). Requires SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION.
const env = loadSmokeEnv();
const ID = '00000000000000000000000000';

const AUTHENTICATED_ROUTES_004: readonly (readonly [string, string])[] = [
  ['GET', '/v1/calendar'],
  ['GET', '/v1/calendar/filter'],
  ['PUT', '/v1/calendar/filter'],
  ['POST', '/v1/reminders'],
  ['GET', '/v1/reminders'],
  ['GET', `/v1/reminders/${ID}`],
  ['DELETE', `/v1/reminders/${ID}`],
  ['POST', `/v1/reminders/${ID}/cancel`],
  ['GET', `/v1/occurrences/${ID}`],
  ['PATCH', `/v1/occurrences/${ID}`],
  ['POST', `/v1/occurrences/${ID}/done`],
  ['POST', `/v1/occurrences/${ID}/snooze`],
  ['DELETE', `/v1/occurrences/${ID}/snooze`],
  ['POST', `/v1/occurrences/${ID}/skip`],
  ['POST', `/v1/occurrences/${ID}/reschedule`],
  ['GET', '/v1/notifications'],
  ['GET', '/v1/notifications/unread-count'],
  ['POST', '/v1/notifications/read'],
];

describe('004 reminders, calendar and notifications smoke (deployed env)', () => {
  it.each(AUTHENTICATED_ROUTES_004)(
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

  it('[FR-103] [NFR-009] POST /v1/email/unsubscribe is public: a malformed token gives 400 VALIDATION_FAILED, not 401', async () => {
    const res = await fetchWithRetry(
      `${env.apiUrl}/v1/email/unsubscribe?t=not-a-token`,
      { method: 'POST' },
      { accept: (r) => r.status === 400 },
    );
    expect(res.status).toBe(400);
    const body: unknown = await res.json();
    expect(ApiErrorSchema.parse(body).code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body)).not.toMatch(/stack|\.ts:\d+|\.js:\d+/i);
  });
});
