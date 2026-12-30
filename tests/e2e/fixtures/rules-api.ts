// Network mock of the 009 rabies rules routes [US-051] [US-055] [US-068] [US-069] [FR-152] [FR-168] [FR-200] [FR-201]
// [FR-203]. Pure helpers (no Playwright import) wired into the existing handlers, so every older spec keeps working:
//  - `GET /v1/pets/{petId}/rabies-status` answers `unknown` with `missing: ['rules_unavailable']` (pets-api.ts and
//    mock-cognito.ts), and the health-status `rabies` slot carries the same default (health-api.ts);
//  - `GET /v1/public/rules` answers `not_published` (mock-cognito.ts, anonymous);
//  - `/v1/admin/rules*` answers 404 until a spec sets `state.rules` on the account API (account-api.ts); then
//    `handleRulesAdmin` serves overview, version, draft create / save / discard, run, publish and verification.
// Every answer is synthetic and mirrors specs/009-rabies-rules-engine/contracts/openapi.yaml.

export interface FixtureAnswer {
  status: number;
  body?: unknown;
}

/** The rabies slot of the 005 health-status and dashboard payloads, widened by 009 (optional fields only). */
export const DEFAULT_RABIES_SLOT = { status: 'unknown', missing: ['rules_unavailable'] } as const;

/** `RabiesStatus` answered by default: the rules are not published yet (`rules: null`, no checks). */
export function defaultRabiesStatus(petId: string, date?: string | null): Record<string, unknown> {
  return {
    petId,
    date:
      date ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date()),
    status: 'unknown',
    missing: ['rules_unavailable'],
    actions: [],
    toVerify: [],
    checks: [],
    rules: null,
    computedAt: new Date().toISOString(),
  };
}

export const RABIES_STATUS_PATH = /^\/v1\/pets\/([^/]+)\/rabies-status$/;
export const PUBLIC_RULES_PATH = '/v1/public/rules';

/** `PublicRulesNotPublished`, the default of `GET /v1/public/rules`. */
export const DEFAULT_PUBLIC_RULES = { status: 'not_published', packId: 'eu-internal' } as const;

/** State of the admin routes. A spec sets `rules` on the account API state; `null` keeps them 404. */
export interface RulesAdminFixture {
  /** `RulesOverview` answered by `GET /v1/admin/rules`. */
  overview: Record<string, unknown>;
  /** `RulesVersionView` per version id (drafts carry `rowVersion`, the `If-Match` value). */
  versions: Record<string, Record<string, unknown>>;
  /** `RunResult` answered by `POST .../runs` (default: a run with 0 cases). */
  run?: Record<string, unknown>;
  /** Next write answer overrides (for example `{ status: 409, body: {...} }`), consumed once. */
  nextAnswer?: FixtureAnswer;
}

export const FIXTURE_RUN_ID = '01R00000000000000000000099';

function error(
  status: number,
  code: string,
  key: string,
  details?: Record<string, unknown>,
): FixtureAnswer {
  return { status, body: { code, message: `errors.${key}`, ...(details ? { details } : {}) } };
}

function parseIfMatch(headers: Record<string, string>): number | undefined {
  const m = /^"v(\d+)"$/.exec(headers['if-match'] ?? '');
  return m ? Number(m[1]) : undefined;
}

/**
 * Serves the admin rules routes from `rules`; `undefined` means "not a rules route" (the caller continues).
 * Role checks are not mocked (the staff guard of account-api.ts already refuses non-staff callers).
 */
export function handleRulesAdmin(
  rules: RulesAdminFixture,
  method: string,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): FixtureAnswer | undefined {
  if (!path.startsWith('/v1/admin/rules')) return undefined;
  if (method !== 'GET' && rules.nextAnswer) {
    const answer = rules.nextAnswer;
    delete rules.nextAnswer;
    return answer;
  }
  if (path === '/v1/admin/rules' && method === 'GET') return { status: 200, body: rules.overview };

  const versionMatch = /^\/v1\/admin\/rules\/versions\/([^/]+)(\/verifications)?$/.exec(path);
  if (versionMatch) {
    const view = rules.versions[decodeURIComponent(versionMatch[1] ?? '')];
    if (!view) return error(404, 'NOT_FOUND', 'notFound');
    if (!versionMatch[2] && method === 'GET') return { status: 200, body: view };
    if (versionMatch[2] && method === 'POST') {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(
        new Date(),
      );
      const verification = { ...(view.verification as Record<string, unknown>) };
      for (const code of (body.ruleCodes as string[] | undefined) ?? []) {
        verification[code] = { date: today, source: body.source, origin: 'reverification' };
      }
      view.verification = verification;
      return { status: 200, body: view };
    }
    return undefined;
  }

  if (path === '/v1/admin/rules/drafts' && method === 'POST') {
    if (rules.overview.draft)
      return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly', { reason: 'draft_exists' });
    const basedOn =
      typeof body.basedOn === 'string' ? body.basedOn : (rules.overview.current as string);
    const source = rules.versions[basedOn];
    if (!source) return error(404, 'NOT_FOUND', 'notFound');
    const version = '2099.1';
    const draft = {
      version,
      status: 'draft',
      state: 'draft',
      basedOn,
      content: structuredClone(source.content),
      verification: {},
      rowVersion: 1,
    };
    rules.versions[version] = draft;
    rules.overview = {
      ...rules.overview,
      draft: { version, basedOn, updatedAt: new Date().toISOString(), updatedByName: 'Staff' },
    };
    return { status: 201, body: draft };
  }

  const draftMatch = /^\/v1\/admin\/rules\/drafts\/([^/]+)(?:\/(runs|publish))?$/.exec(path);
  if (draftMatch) {
    const version = decodeURIComponent(draftMatch[1] ?? '');
    const view = rules.versions[version];
    if (!view) return error(404, 'NOT_FOUND', 'notFound');
    if (view.status !== 'draft') {
      return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly', { reason: 'version_published' });
    }
    const verb = draftMatch[2];
    if (verb === 'runs' && method === 'POST') {
      const run = rules.run ?? {
        runId: FIXTURE_RUN_ID,
        runAt: new Date().toISOString(),
        contentSha256: 'a'.repeat(64),
        engineVersion: '1.0.0',
        comparedWith: null,
        total: 0,
        passed: 0,
        failed: 0,
        differs: 0,
        results: [],
      };
      rules.run = run;
      return { status: 200, body: run };
    }
    const ifMatch = parseIfMatch(headers);
    if (ifMatch === undefined) {
      return error(400, 'VALIDATION_FAILED', 'validationFailed', {
        issues: [{ path: 'header.If-Match', code: 'invalid_type' }],
      });
    }
    if (ifMatch !== view.rowVersion) {
      return error(409, 'VERSION_CONFLICT', 'versionConflict', { current: view });
    }
    if (!verb && method === 'PUT') {
      view.content = body.content;
      view.rowVersion = Number(view.rowVersion) + 1;
      return { status: 200, body: view };
    }
    if (!verb && method === 'DELETE') {
      delete rules.versions[version];
      rules.overview = { ...rules.overview, draft: null };
      return { status: 204 };
    }
    if (verb === 'publish' && method === 'POST') {
      if (!rules.run || body.runId !== rules.run.runId) {
        return error(409, 'RESOURCE_READ_ONLY', 'resourceReadOnly', { reason: 'run_required' });
      }
      if (Number(rules.run.failed) > 0 && !body.justification) {
        return error(400, 'VALIDATION_FAILED', 'validationFailed', {
          issues: [{ path: 'justification', code: 'justification_required' }],
        });
      }
      view.status = 'published';
      view.state = 'scheduled';
      view.publishedAt = new Date().toISOString();
      rules.overview = { ...rules.overview, draft: null };
      return { status: 200, body: view };
    }
  }
  return undefined;
}
