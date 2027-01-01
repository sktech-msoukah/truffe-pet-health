// Network mocks for the 002 e2e [US-007..US-014] [US-065] [US-066] [FR-014] [FR-016..FR-023] [FR-029]
// [FR-031] [FR-190..FR-194] [NFR-022]: preferences, change e-mail, exports, deletion, acceptances
// and the back-office routes. Installed after `MockBackend.install` (a route registered later runs
// first); anything it does not handle falls back to the 001 mock, so sessions, Cognito and the
// other `/v1/me/*` routes behave as in 001. Nothing leaves the machine.
import { metricsResponse } from './metrics-api.ts';
import type { Page, Route } from '@playwright/test';
import { handleRulesAdmin, type RulesAdminFixture } from './rules-api.ts';
import {
  API_ORIGIN,
  VALID_CODE,
  type MockBackend,
  type MockUser,
  type StaffRoleName,
} from './mock-cognito.ts';

export interface PreferencesDoc {
  displayName: string | null;
  language: 'fr' | 'en';
  timeZone: string;
  homeCountry: string;
  notify: {
    emailReminders: boolean;
    sendTime: string;
    defaultLeadDays: number[];
    weeklyDigest: boolean;
    importReadyEmails: boolean;
  };
  version: number;
  pendingEmailChange?: { newEmailMasked: string; expiresAt: string };
}

export interface ExportJobDoc {
  exportId: string;
  status: 'pending' | 'ready' | 'failed' | 'cancelled';
  requestedAt: string;
  readyAt?: string;
  availableUntil?: string;
  sizeBytes?: number;
}

export interface AdminUserDoc {
  userId: string;
  email: string;
  createdAt: string;
  verification: 'confirmed' | 'unconfirmed';
  lastSignInAt?: string | null;
  status: 'active' | 'disabled' | 'deleting';
  counts: { pets: number; documents: number; imports: number };
  quota: { used: number; limit: number; month: string };
  emailDeliveryStatus: 'delivering' | 'suppressed';
  mfaEnabled: boolean;
  roles: StaffRoleName[];
}

export interface AuditEntryDoc {
  at: string;
  action: string;
  actorId: string;
  actorRoles?: StaffRoleName[];
  targetType: string;
  targetId: string;
  reason?: string | null;
  correlationId?: string | null;
}

export interface AccountApi {
  /** Account-side state, mutable from the tests. */
  preferences: PreferencesDoc;
  exports: ExportJobDoc[];
  /** Next `PUT /v1/me/preferences` answers 412 VERSION_CONFLICT (stale `If-Match`). */
  conflictNext: boolean;
  /** `POST /v1/me/exports` answers 429 with this `retryAt`. */
  exportRateLimitedUntil: string | null;
  /** A pending export becomes ready on the next list call (the UI polls every 5 s). */
  autoReady: boolean;
  /** Recorded requests, for assertions. */
  calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[];
  /** Back office. */
  adminUsers: AdminUserDoc[];
  audit: AuditEntryDoc[];
  downloads: string[];
  /**
   * 008 `AiConfigView` answered by `GET /v1/admin/ai-config` (and the base of `PUT`, version + 1). `null` (default)
   * keeps the admin AI routes 404, as older specs expect.
   */
  aiConfig: Record<string, unknown> | null;
  /**
   * 008 `FeedbackDetail` items of the admin inbox (`/v1/admin/feedback*`). `null` (default) keeps the routes 404;
   * an array enables list, detail and resolve (the page route stays 404 `page_unavailable`).
   */
  feedback: Record<string, unknown>[] | null;
  /**
   * 009 rules catalogue of the back office (`/v1/admin/rules*`, see rules-api.ts). `null` (default) keeps the routes
   * 404 and the `rulesCatalog` capability off, as older specs expect; a fixture enables overview, version, draft,
   * run, publish and verification, for the roles rules-editor and admin.
   */
  rules: RulesAdminFixture | null;
}

/** 26-character Crockford id (the API uses ULIDs). */
export function exportId(seed: number): string {
  return `01J${String(seed).padStart(23, '0')}`;
}

export const EXPORT_FILE_URL = 'https://truffe-e2e-exports.s3.eu-west-1.amazonaws.com/export.zip';

const NOW = Date.now();
const iso = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString();
const HOUR = 3_600_000;

function subOf(authorization: string | undefined): string | undefined {
  const raw = (authorization ?? '').replace(/^Bearer\s+/i, '');
  try {
    return (
      JSON.parse(Buffer.from(raw.split('.')[1] ?? '', 'base64url').toString()) as { sub?: string }
    ).sub;
  } catch {
    return undefined;
  }
}

export function sampleAdminUser(overrides: Partial<AdminUserDoc> = {}): AdminUserDoc {
  return {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'claire@example.com',
    createdAt: '2026-02-03T10:00:00.000Z',
    verification: 'confirmed',
    lastSignInAt: '2026-12-10T08:30:00.000Z',
    status: 'active',
    counts: { pets: 2, documents: 5, imports: 1 },
    quota: { used: 1, limit: 3, month: '2026-12' },
    emailDeliveryStatus: 'delivering',
    mfaEnabled: true,
    roles: [],
    ...overrides,
  };
}

/** Installs the 002 routes on a page whose 001 backend is already installed. */
export async function installAccountApi(page: Page, backend: MockBackend): Promise<AccountApi> {
  const state: AccountApi = {
    preferences: {
      displayName: null,
      language: 'en',
      timeZone: 'Europe/Brussels',
      homeCountry: 'BE',
      notify: {
        emailReminders: true,
        sendTime: '09:00',
        defaultLeadDays: [7, 0],
        weeklyDigest: false,
        importReadyEmails: true,
      },
      version: 3,
    },
    exports: [],
    conflictNext: false,
    exportRateLimitedUntil: null,
    autoReady: true,
    calls: [],
    adminUsers: [sampleAdminUser()],
    audit: [],
    downloads: [],
    aiConfig: null,
    feedback: null,
    rules: null,
  };
  let exportCounter = 0;
  let emailChange: { newEmail: string } | null = null;

  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    const method = request.method();
    const path = url.pathname;
    const caller = [...backend.users.values()].find(
      (u) => u.sub === subOf(request.headers().authorization),
    );
    if (!caller) return route.fallback();

    let body: Record<string, unknown> = {};
    try {
      body = request.postData() ? (JSON.parse(request.postData() ?? '') as typeof body) : {};
    } catch {
      body = {};
    }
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
    const error = (
      status: number,
      code: string,
      key: string,
      details?: Record<string, unknown>,
    ): Promise<void> =>
      json(status, { code, message: `errors.${key}`, ...(details ? { details } : {}) });

    const mine = (candidate: string): boolean => path === candidate;
    const known =
      path.startsWith('/v1/admin/') ||
      mine('/v1/me/preferences') ||
      mine('/v1/me/email-change') ||
      mine('/v1/me/email-change/verify') ||
      mine('/v1/me/exports') ||
      /^\/v1\/me\/exports\/[^/]+\/download$/.test(path) ||
      mine('/v1/me/deletion') ||
      mine('/v1/me/acceptances');
    if (!known) return route.fallback();
    state.calls.push({ method, path: path + url.search, body, headers: request.headers() });

    // ------------------------------------------------------------ preferences
    if (mine('/v1/me/preferences')) {
      if (method === 'GET') return json(200, state.preferences);
      if (method === 'PUT') {
        const sent = Number(String(request.headers()['if-match'] ?? '').replace(/[^0-9]/g, ''));
        if (state.conflictNext || sent !== state.preferences.version) {
          state.conflictNext = false;
          return error(412, 'VERSION_CONFLICT', 'versionConflict');
        }
        state.preferences = {
          ...state.preferences,
          ...(body as Partial<PreferencesDoc>),
          version: state.preferences.version + 1,
        };
        if (state.preferences.language !== caller.language)
          caller.language = state.preferences.language;
        return json(200, state.preferences);
      }
    }

    // ------------------------------------------------------------ change e-mail (two steps)
    if (mine('/v1/me/email-change') && method === 'POST') {
      if (body.password !== caller.password)
        return error(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      emailChange = { newEmail: String(body.newEmail) };
      const expiresAt = iso(24 * HOUR);
      state.preferences.pendingEmailChange = { newEmailMasked: 'n***@e***.com', expiresAt };
      return json(202, { status: 'code_sent_if_possible', expiresAt });
    }
    if (mine('/v1/me/email-change/verify') && method === 'POST') {
      if (body.password !== caller.password)
        return error(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      if (!emailChange || body.code !== VALID_CODE)
        return error(400, 'INVALID_VERIFICATION_CODE', 'invalidVerificationCode');
      backend.users.delete(caller.email);
      caller.email = emailChange.newEmail.toLowerCase();
      backend.users.set(caller.email, caller);
      emailChange = null;
      delete state.preferences.pendingEmailChange;
      return json(200, { status: 'email_changed' });
    }

    // ------------------------------------------------------------ exports
    if (mine('/v1/me/exports')) {
      if (method === 'GET') {
        if (state.autoReady) {
          state.exports = state.exports.map((job) =>
            job.status === 'pending'
              ? {
                  ...job,
                  status: 'ready',
                  readyAt: iso(0),
                  availableUntil: iso(7 * 24 * HOUR),
                  sizeBytes: 2048,
                }
              : job,
          );
        }
        return json(200, { items: state.exports });
      }
      if (method === 'POST') {
        if (state.exportRateLimitedUntil) {
          return error(429, 'RATE_LIMITED', 'exportLimit', {
            retryAt: state.exportRateLimitedUntil,
          });
        }
        exportCounter += 1;
        const job: ExportJobDoc = {
          exportId: exportId(exportCounter),
          status: 'pending',
          requestedAt: iso(0),
        };
        state.exports = [job, ...state.exports];
        return json(202, job);
      }
    }
    const download = /^\/v1\/me\/exports\/([^/]+)\/download$/.exec(path);
    if (download && method === 'GET') {
      const id = decodeURIComponent(download[1] ?? '');
      const job = state.exports.find((j) => j.exportId === id);
      if (!job) return error(404, 'NOT_FOUND', 'notFound');
      if (job.status !== 'ready') return error(409, 'EXPORT_NOT_READY', 'exportNotReady');
      if (Date.parse(job.availableUntil ?? '') <= Date.now())
        return error(410, 'EXPORT_EXPIRED', 'exportExpired');
      state.downloads.push(id);
      return json(200, { url: EXPORT_FILE_URL, expiresAt: iso(HOUR / 4) });
    }

    // ------------------------------------------------------------ deletion
    if (mine('/v1/me/deletion') && method === 'POST') {
      if (body.password !== caller.password)
        return error(400, 'INVALID_CREDENTIALS', 'invalidCredentials');
      return json(202, { status: 'deletion_requested', requestedAt: iso(0) });
    }

    // ------------------------------------------------------------ acceptances
    if (mine('/v1/me/acceptances') && method === 'POST') {
      const items = (body.items ?? []) as { docType: string }[];
      caller.pendingAcceptances = caller.pendingAcceptances.filter(
        (p) => !items.some((i) => i.docType === p.docType),
      );
      return json(200, { pending: caller.pendingAcceptances });
    }

    // ------------------------------------------------------------ back office
    if (path.startsWith('/v1/admin/'))
      return handleAdmin(caller, method, path, url, body, json, error);
    return route.fallback();
  };

  const handleAdmin = (
    caller: MockUser,
    method: string,
    path: string,
    url: URL,
    body: Record<string, unknown>,
    json: (status: number, payload: unknown) => Promise<void>,
    error: (status: number, code: string, key: string) => Promise<void>,
  ): Promise<void> => {
    // Non-staff callers: the area does not exist (404), same as an unknown route.
    if (caller.staffRoles.length === 0) return error(404, 'NOT_FOUND', 'notFound');
    if (path === '/v1/admin/me') {
      // 008 capabilities follow the opt-in state and the roles (AI page: admin; inbox: support, admin, rules-editor).
      const capabilities = {
        ...(state.aiConfig && caller.staffRoles.includes('admin') ? { aiConfig: true } : {}),
        ...(state.feedback ? { feedbackInbox: true } : {}),
        ...(state.rules && caller.staffRoles.some((r) => r === 'admin' || r === 'rules-editor')
          ? { rulesCatalog: true }
          : {}),
      };
      return json(200, {
        roles: caller.staffRoles,
        ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
      });
    }
    if (path === '/v1/admin/users/search' && method === 'POST') {
      const found = state.adminUsers.find((u) => u.email === String(body.email).toLowerCase());
      if (!found) return error(404, 'NOT_FOUND', 'notFound');
      return json(200, toMetadata(found));
    }
    if (path === '/v1/admin/audit' && method === 'GET') {
      const action = url.searchParams.get('action');
      const cursor = url.searchParams.get('cursor');
      const rows = state.audit.filter((e) => !action || e.action === action);
      const pageSize = 2;
      const start = cursor ? Number(cursor) : 0;
      const items = rows.slice(start, start + pageSize);
      const next = start + pageSize < rows.length ? String(start + pageSize) : undefined;
      return json(200, { items, ...(next ? { nextCursor: next } : {}) });
    }
    // 008 opt-in routes: 404 until a spec fills `aiConfig` or `feedback`.
    if (path === '/v1/admin/ai-config' && state.aiConfig) {
      if (method === 'GET') return json(200, state.aiConfig);
      if (method === 'PUT') {
        // The view is strict: `modelSettings` goes into the models, `reason` into a new first history row.
        const { reason, modelSettings, ...edited } = body as Record<string, unknown> & {
          reason?: string;
          modelSettings?: Record<string, unknown>;
        };
        const before = state.aiConfig as Record<string, unknown> & {
          version: number;
          models: Record<string, unknown>[];
          history: Record<string, unknown>[];
        };
        const activeModelId = String(edited.activeModelId ?? before.activeModelId);
        const version = Number(before.version ?? 0) + 1;
        state.aiConfig = {
          ...before,
          ...edited,
          version,
          effectiveModelId: activeModelId,
          models: before.models.map((m) => ({
            ...m,
            active: m.modelId === activeModelId,
            ...(modelSettings?.[String(m.modelId)]
              ? { settings: modelSettings[String(m.modelId)] }
              : {}),
          })),
          history: [
            {
              changedAt: iso(0),
              by: sampleAdminUser().userId,
              fromVersion: version - 1,
              toVersion: version,
              changed: [
                ...(
                  ['activeModelId', 'monthlyImportQuota', 'spendCapUsd', 'fileLimits'] as const
                ).filter(
                  (k) => k in edited && JSON.stringify(edited[k]) !== JSON.stringify(before[k]),
                ),
                ...(modelSettings &&
                before.models.some(
                  (m) =>
                    JSON.stringify(modelSettings[String(m.modelId)]) !== JSON.stringify(m.settings),
                )
                  ? (['modelSettings'] as const)
                  : []),
              ],
              reason: String(reason ?? ''),
            },
            ...before.history,
          ].slice(0, 20),
        };
        return json(200, state.aiConfig);
      }
    }
    if (state.rules && path.startsWith('/v1/admin/rules')) {
      if (!caller.staffRoles.some((r) => r === 'admin' || r === 'rules-editor')) {
        return error(404, 'NOT_FOUND', 'notFound');
      }
      const answer = handleRulesAdmin(
        state.rules,
        method,
        path,
        body,
        state.calls.at(-1)?.headers ?? {},
      );
      if (answer) {
        return json(answer.status, answer.body);
      }
    }
    if (path === '/v1/admin/metrics' && method === 'GET') {
      // 011: read-only operations metrics for support, rules-editor and admin (default answer, no opt-in).
      if (
        !caller.staffRoles.some((r) => r === 'admin' || r === 'support' || r === 'rules-editor')
      ) {
        return error(404, 'NOT_FOUND', 'notFound');
      }
      return json(200, metricsResponse(url.searchParams.get('month')));
    }
    if (path === '/v1/admin/feedback' && method === 'GET' && state.feedback) {
      const status = url.searchParams.get('status') ?? 'open';
      const category = url.searchParams.get('category');
      const items = state.feedback
        .filter((f) => f.status === status && (!category || f.category === category))
        .map((f) => ({
          userId: f.userId,
          feedbackId: f.feedbackId,
          category: f.category,
          status: f.status,
          createdAt: f.createdAt,
          textPreview: (typeof f.text === 'string' ? f.text : '').slice(0, 120),
          pagePermission: f.pagePermission,
        }));
      return json(200, { items });
    }
    const feedbackMatch = /^\/v1\/admin\/feedback\/([^/]+)\/([^/]+)(?:\/(page|resolve))?$/.exec(
      path,
    );
    if (feedbackMatch && state.feedback) {
      const item = state.feedback.find(
        (f) =>
          f.userId === decodeURIComponent(feedbackMatch[1] ?? '') &&
          f.feedbackId === decodeURIComponent(feedbackMatch[2] ?? ''),
      );
      if (!item) return error(404, 'NOT_FOUND', 'notFound');
      const verb = feedbackMatch[3];
      if (!verb && method === 'GET') return json(200, item);
      if (verb === 'resolve' && method === 'POST') {
        item.status = 'resolved';
        item.resolvedAt = iso(0);
        item.version = Number(item.version ?? 1) + 1;
        item.pagePermission = { state: 'ended' };
        return json(200, item);
      }
      if (verb === 'page' && method === 'GET') return error(404, 'NOT_FOUND', 'notFound');
    }
    const match = /^\/v1\/admin\/users\/([^/]+)(?:\/([a-z-]+))?$/.exec(path);
    if (match) {
      const id = decodeURIComponent(match[1] ?? '');
      const verb = match[2];
      const user = state.adminUsers.find((u) => u.userId === id);
      if (!user) return error(404, 'NOT_FOUND', 'notFound');
      if (!verb && method === 'GET') return json(200, toMetadata(user));
      if (verb === 'roles' && method === 'PUT') {
        user.roles = (body.roles as StaffRoleName[]) ?? [];
        return json(200, { roles: user.roles, effectiveAfterTokenRefresh: true });
      }
      if (method === 'POST') {
        if (verb === 'deletion') {
          user.status = 'deleting';
          return json(202, { status: 'deletion_requested', requestedAt: iso(0) });
        }
        if (verb === 'disable') user.status = 'disabled';
        if (verb === 'enable') user.status = 'active';
        if (verb === 'quota-reset') user.quota.used = 0;
        if (verb === 'mfa-reset') user.mfaEnabled = false;
        return json(200, toMetadata(user));
      }
    }
    return error(404, 'NOT_FOUND', 'notFound');
  };

  await page.route(new RegExp(`^${API_ORIGIN.replace(/[.]/g, '\\.')}/v1/(me|admin)/`), handle);
  // The signed export URL: a download, served from an allowed-by-mock origin (S3 in production).
  await page.route(EXPORT_FILE_URL, (route) =>
    route.fulfill({
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="truffe-export.zip"',
      },
      body: 'PK',
    }),
  );
  return state;
}

function toMetadata(user: AdminUserDoc): Omit<AdminUserDoc, 'email'> {
  const { email: _email, ...metadata } = user;
  return metadata;
}
