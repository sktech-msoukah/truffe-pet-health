// Network mock of the 007 AI import [US-044] [US-047] [US-049] [FR-123] [FR-126] [FR-144]: `/v1/imports*`. The default
// answers are the empty ones (no import, every id unknown), so every older spec keeps working (the dashboard answers
// no pending import, see dashboard-api.ts). A spec that needs data installs its own `installImportsApi(page)` after
// sign-in (the later route wins) and fills `imports`, `reviews`, `pageUrls` and `reminderProposals`, or answers writes
// through `onWrite`. No AI call is ever made: every answer is synthetic and mirrors contracts/openapi.yaml.
import type { Page, Route } from '@playwright/test';
import { API_ORIGIN } from './mock-cognito.ts';

export interface ImportsWrite {
  method: string;
  path: string;
  query: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface ImportsWriteAnswer {
  status: number;
  /** Omit for 204. */
  body?: unknown;
  headers?: Record<string, string>;
}

export interface ImportsApi {
  /** `ImportListItem` by import id (default: none, so the list is empty). */
  items: Map<string, Record<string, unknown>>;
  /** `ImportView` by import id (`GET /imports/:id`). Default: absent, answered 404. */
  imports: Map<string, unknown>;
  /** `ImportReview` by import id (`GET /imports/:id/review`). Default: absent, answered 404. */
  reviews: Map<string, unknown>;
  /** `PageUrls` by `<importId>/<fileId>`. Default: absent, answered 404. */
  pageUrls: Map<string, unknown>;
  /** `ReminderProposalList` items by import id (default: empty list). */
  reminderProposals: Map<string, unknown[]>;
  /** Replaces the list answer: receives the request URL (limit, cursor). */
  listResponder?: (url: URL) => { items: unknown[]; nextCursor?: string } | undefined;
  /** Answers POST/PATCH/DELETE. Return `undefined` to let the request fall through (404 by default). */
  onWrite?: (write: ImportsWrite) => ImportsWriteAnswer | undefined;
  calls: { method: string; path: string }[];
  writes: ImportsWrite[];
}

const IMPORTS_PATH = /^\/v1\/imports(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?(?:\/([^/]+))?$/;

export async function installImportsApi(page: Page): Promise<ImportsApi> {
  const state: ImportsApi = {
    items: new Map(),
    imports: new Map(),
    reviews: new Map(),
    pageUrls: new Map(),
    reminderProposals: new Map(),
    calls: [],
    writes: [],
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const match = IMPORTS_PATH.exec(url.pathname);
    if (!match) return route.fallback();
    const [, importId, sub, third] = match;
    const cors = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag,retry-after',
      vary: 'origin',
    };
    const json = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    const notFound = (): Promise<void> =>
      json(404, { code: 'NOT_FOUND', message: 'errors.notFound' });
    if (method !== 'GET') {
      let body: Record<string, unknown> = {};
      try {
        body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
      } catch {
        body = {};
      }
      const write: ImportsWrite = {
        method,
        path: url.pathname,
        query: url.search.replace(/^\?/, ''),
        body,
        headers: request.headers(),
      };
      const answer = state.onWrite?.(write);
      if (!answer) return notFound();
      state.writes.push(write);
      const headers = { ...cors, ...answer.headers };
      if (answer.body === undefined) return route.fulfill({ status: answer.status, headers });
      return route.fulfill({
        status: answer.status,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(answer.body),
      });
    }
    state.calls.push({ method, path: url.pathname + url.search });
    if (!importId) {
      const custom = state.listResponder?.(url);
      if (custom) return json(200, custom);
      return json(200, { items: [...state.items.values()] });
    }
    if (!sub)
      return state.imports.has(importId) ? json(200, state.imports.get(importId)) : notFound();
    if (sub === 'review' && !third) {
      return state.reviews.has(importId) ? json(200, state.reviews.get(importId)) : notFound();
    }
    if (sub === 'files' && third) {
      const key = `${importId}/${third}`;
      return state.pageUrls.has(key) ? json(200, state.pageUrls.get(key)) : notFound();
    }
    if (sub === 'reminder-proposals') {
      return json(200, { items: state.reminderProposals.get(importId) ?? [] });
    }
    return notFound();
  };
  await page.route(new RegExp(`^${API_ORIGIN.replace(/[.]/g, '[.]')}/v1/imports(/|\\?|$)`), handle);
  return state;
}

// ---------------------------------------------------------------------------- builders (synthetic data)

const STAMP = '2026-12-20T10:00:00Z';

/** 26-character import id (Crockford alphabet): `01JIIII...` + two digits. */
export const iid = (n: number): string => `01JIIIIIIIIIIIIIIIIIIIII${String(n).padStart(2, '0')}`;

/** A minimal `ImportView` (strict schema): one uploaded file, `ready_for_review`. */
export function importView(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    importId: iid(n),
    status: 'ready_for_review',
    target: { kind: 'new_pet' },
    files: [
      {
        fileId: `01JFFFFFFFFFFFFFFFFFFFFF${String(n).padStart(2, '0')}`,
        index: 0,
        source: 'upload',
        mime: 'application/pdf',
        pages: 1,
        status: 'done',
      },
    ],
    fileCount: 1,
    pageCount: 1,
    keepOriginals: false,
    createdAt: STAMP,
    version: 1,
    ...extra,
  };
}

/** An `ImportListItem` matching `importView(n)`. */
export function importItem(
  n: number,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    importId: iid(n),
    status: 'ready_for_review',
    fileCount: 1,
    pageCount: 1,
    createdAt: STAMP,
    notSaved: true,
    ...extra,
  };
}
