// Network mock of the 005 health records [US-024..US-030] [FR-066] [FR-078] [FR-080]: the timeline, one record and
// the pet health status. The default answers are the empty ones (no record, nothing in progress), so every older spec
// that opens a pet keeps working. Install it AFTER the 003 pets overlay (a route registered later runs first; the pets
// overlay answers 404 to any sub-path it does not know). Synthetic data only.
//
// Every extension below is optional and additive: a spec that sets nothing gets the old behaviour. A spec that needs
// data installs its own `installHealthApi(page)` after sign-in (the later route wins) and fills `records`, `doses`,
// `healthStatus`, or answers writes through `onWrite`.
import type { Page, Route } from '@playwright/test';
import { todayLocal } from './dashboard-api.ts';
import { API_ORIGIN } from './mock-cognito.ts';
import { DEFAULT_RABIES_SLOT } from './rules-api.ts';

export interface HealthWrite {
  method: string;
  path: string;
  /** Query string without the leading `?`. */
  query: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
  petId: string;
  /** Third path segment after `/records/` (the record id), when present. */
  recordId?: string;
  /** Action segment (`complete`, `cancel`, `stop`) when present. */
  action?: string;
}

export interface HealthWriteAnswer {
  status: number;
  /** Omit for 204. */
  body?: unknown;
}

export interface HealthApi {
  /** Timeline items per pet id (default: none). Shape of `TimelineItem`. */
  timeline: Map<string, unknown[]>;
  /** Record views by record id (`GET /records/:id`). Default: absent, answered 404. */
  records: Map<string, unknown>;
  /** Dose lists by record id (`GET /records/:id/doses`). Default: absent, answered 404. */
  doses: Map<string, unknown>;
  /** Health status per pet id. Default: the empty status. */
  healthStatus: Map<string, unknown>;
  /** Replaces the timeline answer (filters and search): receives the request URL. */
  timelineResponder?: (petId: string, url: URL) => unknown[] | undefined;
  /** Answers POST/PATCH/DELETE under `/records`. Return `undefined` to let the request fall through. */
  onWrite?: (write: HealthWrite) => HealthWriteAnswer | undefined;
  calls: { method: string; path: string }[];
  /** Every write seen (with its parsed body), in order. */
  writes: HealthWrite[];
}

export async function installHealthApi(page: Page): Promise<HealthApi> {
  const state: HealthApi = {
    timeline: new Map(),
    records: new Map(),
    doses: new Map(),
    healthStatus: new Map(),
    calls: [],
    writes: [],
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const match = /^\/v1\/pets\/([^/]+)\/(records|health-status)(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(
      url.pathname,
    );
    if (!match) return route.fallback();
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const petId = decodeURIComponent(match[1] ?? '');
    if (method !== 'GET') {
      if (!state.onWrite) return route.fallback();
      let body: Record<string, unknown> = {};
      try {
        body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
      } catch {
        body = {};
      }
      const write: HealthWrite = {
        method,
        path: url.pathname,
        query: url.search.replace(/^\?/, ''),
        body,
        headers: request.headers(),
        petId,
        ...(match[3] ? { recordId: decodeURIComponent(match[3]) } : {}),
        ...(match[4] ? { action: match[4] } : {}),
      };
      const answer = state.onWrite(write);
      if (!answer) return route.fallback();
      state.writes.push(write);
      if (answer.body === undefined) return route.fulfill({ status: answer.status, headers: cors });
      return json(answer.status, answer.body);
    }
    state.calls.push({ method, path: url.pathname + url.search });
    if (match[2] === 'health-status' && !match[3]) {
      return json(
        200,
        state.healthStatus.get(petId) ?? {
          today: todayLocal(),
          vaccinations: [],
          conditions: [],
          courses: [],
          rabies: { ...DEFAULT_RABIES_SLOT },
        },
      );
    }
    if (match[2] === 'records' && !match[3]) {
      const custom = state.timelineResponder?.(petId, url);
      return json(200, { items: custom ?? state.timeline.get(petId) ?? [] });
    }
    if (match[2] === 'records' && match[3] && !match[4] && state.records.has(match[3])) {
      return json(200, state.records.get(match[3]));
    }
    if (match[2] === 'records' && match[3] && match[4] === 'doses' && state.doses.has(match[3])) {
      return json(200, state.doses.get(match[3]));
    }
    return json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
  };
  await page.route(
    new RegExp(`^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/pets/[^/]+/(records|health-status)`),
    handle,
  );
  return state;
}

// ---------------------------------------------------------------------------- builders (synthetic data)

/** 26-character record / series id: `01JAAAAAAAAAAAAAAAAAAAAA` + two digits. */
export const rid = (n: number): string => `01JAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;

export function shiftDay(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const STAMP = '2026-12-20T10:00:00Z';

export function recordBase(
  petId: string,
  n: number,
  category: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    recordId: rid(n),
    petId,
    category,
    date: shiftDay(todayLocal(), -5),
    origin: { type: 'manual' },
    documents: [],
    linkedReminders: [],
    warnings: [],
    createdAt: STAMP,
    updatedAt: STAMP,
    version: 2,
    ...extra,
  };
}

export function timelineItem(
  n: number,
  category: string,
  title: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    recordId: rid(n),
    category,
    date: shiftDay(todayLocal(), -n),
    title,
    origin: 'manual',
    hasReminder: false,
    updatedAt: STAMP,
    version: 1,
    ...extra,
  };
}
