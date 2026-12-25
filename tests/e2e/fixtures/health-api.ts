// Network mock of the 005 health records [US-024..US-030] [FR-066] [FR-078] [FR-080]: the timeline, one record and
// the pet health status. The default answers are the empty ones (no record, nothing in progress), so every older spec
// that opens a pet keeps working. Install it AFTER the 003 pets overlay (a route registered later runs first; the pets
// overlay answers 404 to any sub-path it does not know). Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { todayLocal } from './dashboard-api.ts';
import { API_ORIGIN } from './mock-cognito.ts';

export interface HealthApi {
  /** Timeline items per pet id (default: none). Shape of `TimelineItem`. */
  timeline: Map<string, unknown[]>;
  calls: { method: string; path: string }[];
}

export async function installHealthApi(page: Page): Promise<HealthApi> {
  const state: HealthApi = { timeline: new Map(), calls: [] };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const match = /^\/v1\/pets\/([^/]+)\/(records|health-status)(?:\/.*)?$/.exec(url.pathname);
    if (!match || method !== 'GET') return route.fallback();
    state.calls.push({ method, path: url.pathname + url.search });
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const petId = decodeURIComponent(match[1] ?? '');
    if (url.pathname === `/v1/pets/${match[1]}/health-status`) {
      return json(200, {
        today: todayLocal(),
        vaccinations: [],
        conditions: [],
        courses: [],
        rabies: { status: 'unknown' },
      });
    }
    if (url.pathname === `/v1/pets/${match[1]}/records`) {
      return json(200, { items: state.timeline.get(petId) ?? [] });
    }
    return json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
  };
  await page.route(
    new RegExp(`^${API_ORIGIN.replace(/[.]/g, '\\.')}/v1/pets/[^/]+/(records|health-status)`),
    handle,
  );
  return state;
}
