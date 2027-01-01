// Network mock of 010 travel readiness [FR-046] [FR-158] [FR-164] [FR-172]: default answers so older specs keep
// working. Coverage is available (IE, MT, FI, NO, GB-NIR), the trip list is empty, a plan is unknown (404), a quick
// check answers `pass`. `state` lets a spec change the coverage or the list before navigating. Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface TravelApi {
  coverage: Record<string, unknown>;
  plans: Record<string, unknown>[];
  /** Plan views by trip id (`GET /v1/travel-plans/:id`); unknown ids answer 404. */
  views: Record<string, Record<string, unknown>>;
  /** Stored results of `GET /v1/travel-plans/:id/results`. */
  history: Record<string, unknown>[];
  /** Answer of `POST /v1/travel-checks` (default: `pass`, nothing to list). */
  checkResult: Record<string, unknown> | null;
  calls: { method: string; path: string }[];
}

export function defaultCoverage(): Record<string, unknown> {
  return {
    status: 'available',
    rules: {
      packId: 'eu-internal',
      version: '2026.1',
      selection: 'effective',
      effectiveFrom: '2026-04-22',
      lastVerifiedOn: '2026-11-10',
      stale: false,
      staleRules: [],
    },
    origins: ['FR', 'BE'],
    destinations: [
      { code: 'IE', zone: 'Europe/Dublin', echinococcus: true, nationalNotes: 0 },
      { code: 'MT', zone: 'Europe/Malta', echinococcus: true, nationalNotes: 0 },
      { code: 'FI', zone: 'Europe/Helsinki', echinococcus: true, nationalNotes: 0 },
      { code: 'NO', zone: 'Europe/Oslo', echinococcus: true, nationalNotes: 0 },
      { code: 'GB-NIR', zone: 'Europe/London', echinococcus: true, nationalNotes: 0 },
    ],
    echinococcusSpecies: ['dog'],
    maxAnimals: 5,
    notCoveredLink: { label: 'EU travel rules', url: 'https://food.ec.europa.eu/' },
  };
}

/** `trip_result_changed` notification (codes only, CL-16); add it with `reminders.addNotification(...)`. */
export function tripResultChangedNotification(
  tripId = '01T99999999999999999999999',
): Record<string, unknown> {
  return {
    type: 'trip_result_changed',
    titleKey: 'notifications.tripResultChanged.title',
    params: { tripId, destination: 'IE', from: 'pass', to: 'action_needed' },
    link: `/app/trips/${tripId}`,
  };
}

/** Default handlers; registered later = runs first, so a spec overlay can still override. */
export async function installTravelApi(page: Page): Promise<TravelApi> {
  const state: TravelApi = {
    coverage: defaultCoverage(),
    plans: [],
    views: {},
    history: [],
    checkResult: null,
    calls: [],
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    state.calls.push({ method: request.method(), path: url.pathname + url.search });
    const headers = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
      'content-type': 'application/json',
    };
    const json = (status: number, body: unknown): Promise<void> =>
      route.fulfill({ status, headers, body: JSON.stringify(body) });
    const { pathname } = url;
    if (request.method() === 'GET' && pathname === '/v1/travel/coverage') {
      return json(200, state.coverage);
    }
    if (request.method() === 'GET' && pathname === '/v1/travel-plans') {
      return json(200, { items: state.plans, nextCursor: null });
    }
    if (request.method() === 'POST' && pathname === '/v1/travel-checks') {
      if (state.checkResult) return json(200, state.checkResult);
      return json(200, {
        evaluatedAt: new Date().toISOString(),
        overall: 'pass',
        reason: null,
        entry: null,
        rules: null,
        tripItems: [],
        pets: [],
        nationalNotes: [],
        notCoveredLink: null,
      });
    }
    const plan = /^\/v1\/travel-plans\/([^/]+)(\/results)?$/.exec(pathname);
    if (request.method() === 'GET' && plan) {
      if (plan[2]) return json(200, { items: state.history });
      const view = state.views[plan[1] ?? ''];
      if (view) return json(200, view);
    }
    return json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
  };
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  await page.route(new RegExp(`^${origin}/v1/travel([-/][^?]*)?([?].*)?$`), handle);
  return state;
}
