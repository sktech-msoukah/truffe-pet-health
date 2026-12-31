// Network mock of the 005 dashboard [US-018] [US-019] [FR-042..FR-045]: `GET /v1/dashboard`. The default answer is
// the empty dashboard (no pet, nothing to do), so every older spec that lands on `/app` keeps working. A spec that
// needs data sets `state.dashboard` before navigating. Responses mirror contracts/openapi.yaml (the web client
// validates them with the strict shared schema). Synthetic data only.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface DashboardDoc {
  today: string;
  pets: unknown[];
  hasArchivedPets: boolean;
  needsAttention: unknown[];
  upcoming: unknown[];
  truncated?: boolean;
  /** 007: imports waiting for review (default: none). Optional on the wire. */
  pendingImports?: unknown[];
  pendingImportsTotal?: number;
  /** 010: upcoming trips (default: none). Optional on the wire. */
  trips?: unknown[];
  tripsTotal?: number;
}

export interface DashboardApi {
  dashboard: DashboardDoc;
  /** Next `GET /v1/dashboard` answers this status (503 for the error state); reset after one use. */
  failNext: number | null;
  calls: number;
}

/** Today in the account time zone (YYYY-MM-DD), the zone the web app uses. */
export function todayLocal(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Brussels',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function emptyDashboard(): DashboardDoc {
  return {
    today: todayLocal(),
    pets: [],
    hasArchivedPets: false,
    needsAttention: [],
    upcoming: [],
    pendingImports: [],
    pendingImportsTotal: 0,
    trips: [],
    tripsTotal: 0,
  };
}

/** Installs the default dashboard handler. Registered later = runs first, so a spec overlay can still override it. */
export async function installDashboardApi(page: Page): Promise<DashboardApi> {
  const state: DashboardApi = { dashboard: emptyDashboard(), failNext: null, calls: 0 };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS' || request.method() !== 'GET') return route.fallback();
    state.calls += 1;
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id',
      vary: 'origin',
    };
    if (state.failNext !== null) {
      const status = state.failNext;
      state.failNext = null;
      return route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'errors.serviceUnavailable' }),
      });
    }
    return route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify(state.dashboard),
    });
  };
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  await page.route(new RegExp(`^${origin}/v1/dashboard([?].*)?$`), handle);
  return state;
}
