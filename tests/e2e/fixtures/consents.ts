// Consent-recovery overlay for the mock backend [FR-003] (CL-19): while `missing` is true every JWT
// route except POST /v1/me/consents answers 409 TERMS_ACCEPTANCE_REQUIRED (details.reason
// consents_missing). Registered after `backend.install`, so it runs first and falls back otherwise.
import type { Page } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface ConsentsOverlay {
  missing: boolean;
  posts: unknown[];
}

export async function installConsentsOverlay(
  page: Page,
  initiallyMissing = true,
): Promise<ConsentsOverlay> {
  const state: ConsentsOverlay = { missing: initiallyMissing, posts: [] };
  await page.route(`${API_ORIGIN}/v1/me/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const origin = request.headers().origin ?? '*';
    const cors = {
      'access-control-allow-origin': origin,
      'access-control-expose-headers': 'x-correlation-id',
      vary: 'origin',
    };
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path === '/v1/me/consents') {
      state.posts.push(JSON.parse(request.postData() ?? '{}'));
      state.missing = false;
      return route.fulfill({ status: 204, headers: cors });
    }
    if (state.missing) {
      return route.fulfill({
        status: 409,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({
          code: 'TERMS_ACCEPTANCE_REQUIRED',
          message: 'errors.termsAcceptanceRequired',
          details: { reason: 'consents_missing' },
        }),
      });
    }
    return route.fallback();
  });
  return state;
}
