// Network mock of the 008 user routes [US-050] [US-067] [US-072] [FR-148] [FR-149] [FR-211]: `GET
// /v1/me/import-allowance` and `POST /v1/feedback`. Defaults (also in mock-cognito.ts): 20 of 20 left, AI not paused,
// feedback answered 201, so every older spec keeps working. A spec changes `state.allowance` (for example remaining 0
// or `aiPaused`) or answers feedback through `onFeedback`. `installImportsApi` installs it, so every page that mocks
// imports also has these routes. Every answer is synthetic and mirrors contracts/openapi.yaml.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN, DEFAULT_ALLOWANCE } from './mock-cognito.ts';

export interface FeedbackCall {
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface GovernanceApi {
  /** `ImportAllowance` answered by `GET /v1/me/import-allowance`. */
  allowance: Record<string, unknown>;
  /** Replaces the `POST /v1/feedback` answer (default 201 with a synthetic `FeedbackCreated`). */
  onFeedback?: (call: FeedbackCall) => { status: number; body?: unknown } | undefined;
  allowanceCalls: number;
  feedback: FeedbackCall[];
}

export async function installGovernanceApi(page: Page): Promise<GovernanceApi> {
  const state: GovernanceApi = {
    allowance: { ...DEFAULT_ALLOWANCE },
    allowanceCalls: 0,
    feedback: [],
  };
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  const cors = (route: Route): Record<string, string> => ({
    'access-control-allow-origin': route.request().headers().origin ?? '*',
    'access-control-expose-headers': 'x-correlation-id,etag,retry-after',
    vary: 'origin',
  });
  const json = (route: Route, status: number, payload: unknown): Promise<void> =>
    route.fulfill({
      status,
      headers: { ...cors(route), 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: JSON.stringify(payload),
    });

  await page.route(new RegExp(`^${origin}/v1/me/import-allowance([?]|$)`), (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    if (request.method() !== 'GET') return route.fallback();
    state.allowanceCalls += 1;
    return json(route, 200, state.allowance);
  });

  await page.route(new RegExp(`^${origin}/v1/feedback([?]|$)`), (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    if (request.method() !== 'POST') return route.fallback();
    let body: Record<string, unknown> = {};
    try {
      body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
    } catch {
      body = {};
    }
    const call: FeedbackCall = { body, headers: request.headers() };
    state.feedback.push(call);
    const custom = state.onFeedback?.(call);
    if (custom) {
      return custom.body === undefined
        ? route.fulfill({ status: custom.status, headers: cors(route) })
        : json(route, custom.status, custom.body);
    }
    return json(route, 201, {
      feedbackId: '01JFFFFFFFFFFFFFFFFFFFFF00',
      category: body.category ?? 'other',
      status: 'open',
      createdAt: new Date().toISOString(),
    });
  });
  return state;
}
