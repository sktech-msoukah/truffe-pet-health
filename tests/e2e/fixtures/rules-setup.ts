// Shared data of the 009 behaviour specs [US-051] [US-055] [US-068] [US-069] [FR-152] [FR-168] [FR-200] [FR-201]
// [FR-203] (T041): rabies status payloads, the public rules page payload, the back office catalogue (overview,
// published and draft versions, runs) and a signed-in staff member with the rules routes on. Synthetic data only;
// payloads mirror contracts/openapi.yaml and are validated by the strict shared schemas inside the web app.
import type { Page, Route } from '@playwright/test';
import type { AccountApi } from './account-api.ts';
import { staffWith } from './governance-setup.ts';
import { FIXTURE_RUN_ID, type RulesAdminFixture, type FixtureAnswer } from './rules-api.ts';
import { API_ORIGIN, type Lang, type MockBackend } from './mock-cognito.ts';
import type { SignedIn } from './screens.ts';

export const RULE_CODES = [
  'RULE-ID-1',
  'RULE-RAB-1',
  'RULE-RAB-2',
  'RULE-RAB-3',
  'RULE-RAB-4',
  'RULE-RAB-5',
  'RULE-TRV-1',
  'RULE-TRV-2',
  'RULE-PSP-1',
  'RULE-ECH-1',
  'RULE-NB-1',
  'RULE-YNG-1',
] as const;

export const SHA = 'a'.repeat(64);
export const VAX = '01HZZZZZZZZZZZZZZZZZZZZZZV';
export const OFFICIAL_URL = 'https://eur-lex.europa.eu/eli/reg/2013/576/oj';

// ---------------------------------------------------------------------------------------------- rabies status

export const RULES_USED = {
  packId: 'eu-internal',
  version: '2026.1',
  selection: 'effective',
  effectiveFrom: '2026-01-01',
  lastVerifiedOn: '2026-10-15',
  stale: false,
  legalBasis: [
    {
      ruleCode: 'RULE-RAB-3',
      citations: ['Regulation (EU) 576/2013'],
      links: [{ label: 'EUR-Lex', url: OFFICIAL_URL }],
    },
  ],
};

type Json = Record<string, unknown>;

const CHECKS = [
  {
    ruleCode: 'RULE-ID-1',
    status: 'pass',
    explanationKey: 'check.RULE-ID-1.pass_microchip',
    params: { identificationDate: '2025-12-01' },
  },
  {
    ruleCode: 'RULE-RAB-3',
    status: 'pass',
    explanationKey: 'check.RULE-RAB-3.pass',
    params: { waitingDays: 21, validFrom: '2026-03-22', vaccinationDate: '2026-03-01' },
    vaccinationId: VAX,
    counts: true,
  },
];

/** A `RabiesStatus` for the five statuses; `partial` overrides any field. */
export function rabiesStatus(
  petId: string,
  status: 'valid' | 'not_yet_valid' | 'expired' | 'invalid' | 'unknown',
  partial: Json = {},
): Json {
  const base: Json = {
    petId,
    date: '2026-11-28',
    status,
    missing: [],
    actions: [],
    toVerify: [],
    checks: CHECKS,
    rules: RULES_USED,
    computedAt: '2026-11-28T09:00:00Z',
  };
  const byStatus: Record<string, Json> = {
    valid: { validFrom: '2026-03-22', validUntil: '2027-02-28', daysLeft: 92 },
    not_yet_valid: { validFrom: '2026-12-20' },
    expired: { endedOn: '2026-11-01' },
    invalid: {
      failedRule: 'RULE-RAB-2',
      checks: [
        CHECKS[0],
        {
          ruleCode: 'RULE-RAB-2',
          status: 'fail',
          explanationKey: 'check.RULE-RAB-2.fail',
          params: { ageWeeks: 9, ageDays: 63, minAgeDays: 84, vaccinationDate: '2026-03-01' },
          vaccinationId: VAX,
          counts: false,
        },
      ],
    },
    unknown: {
      missing: ['valid_until'],
      actions: ['enter_valid_until', 'discuss_with_vet'],
    },
  };
  return { ...base, ...byStatus[status], ...partial };
}

export interface RabiesMock {
  /** Every request (URL) the page sent to the rabies-status route, in order. */
  requests: URL[];
  /** Authorization header of each request. */
  auth: (string | undefined)[];
}

/** Answers `GET /v1/pets/{petId}/rabies-status` with `respond(petId, date)`; later routes run first. */
export async function mockRabies(
  page: Page,
  respond: (petId: string, date: string | null) => Json,
): Promise<RabiesMock> {
  const mock: RabiesMock = { requests: [], auth: [] };
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  await page.route(new RegExp(`^${origin}/v1/pets/[^/]+/rabies-status([?].*)?$`), async (route) => {
    const request = route.request();
    if (request.method() !== 'GET') return route.fallback();
    const url = new URL(request.url());
    mock.requests.push(url);
    mock.auth.push(request.headers().authorization);
    const petId = decodeURIComponent(url.pathname.split('/')[3] ?? '');
    return route.fulfill({
      status: 200,
      headers: {
        'access-control-allow-origin': request.headers().origin ?? '*',
        'content-type': 'application/json',
      },
      body: JSON.stringify(respond(petId, url.searchParams.get('date'))),
    });
  });
  return mock;
}

// ---------------------------------------------------------------------------------------------- public rules

function publicRule(code: string, extra: Json = {}): Json {
  return {
    ruleCode: code,
    title: `Title ${code}`,
    text: `Text of ${code}`,
    params: [],
    legalBasis: [],
    links: [],
    lastVerifiedOn: '2026-10-15',
    ...extra,
  };
}

/** `PublicRules` published, in the requested language (the texts say which language was asked). */
export function publicRules(lang: 'fr' | 'en', withUpcoming = true): Json {
  const version = (id: string, effectiveFrom: string): Json => ({
    version: id,
    effectiveFrom,
    publishedAt: '2026-06-01T08:00:00Z',
    coverage: { destinations: ['IE', 'GB-NIR'] },
    rules: [
      publicRule('RULE-RAB-3', {
        title: `Waiting period (${lang})`,
        params: [{ key: 'waitingDays', value: 21 }],
        legalBasis: ['Regulation (EU) 576/2013, Annex III'],
        links: [{ label: 'EUR-Lex 576/2013', url: OFFICIAL_URL }],
      }),
      publicRule('RULE-ECH-1', {
        title: `Echinococcus (${lang})`,
        lastVerifiedOn: null,
        stale: true,
        params: [
          { key: 'territories', value: ['IE', 'GB-NIR'] },
          { key: 'minHours', value: 24 },
        ],
      }),
    ],
    nationalNotes: [
      {
        destination: 'GB-NIR',
        text: `National note (${lang})`,
        legalBasis: 'Windsor Framework',
        link: { label: 'Official guidance', url: 'https://www.gov.uk/guidance/example' },
      },
    ],
  });
  return {
    status: 'published',
    packId: 'eu-internal',
    lang,
    current: version('2026.1', '2026-06-01'),
    ...(withUpcoming ? { upcoming: version('2027.1', '2027-03-01') } : {}),
  };
}

// ---------------------------------------------------------------------------------------------- back office

const rulesContent = (): Json => {
  const params: Record<string, Json> = {
    'RULE-ID-1': { tattooCutoffDate: '2011-07-03', transponderTransitionDate: '2026-04-22' },
    'RULE-RAB-2': { minAgeDays: 84 },
    'RULE-RAB-3': { waitingDays: 21 },
    'RULE-TRV-1': { species: ['dog', 'cat', 'ferret'] },
    'RULE-PSP-1': { transitionDate: '2026-04-22', legacyAcceptedUntil: '2028-01-01' },
    'RULE-ECH-1': { territories: ['IE'], minHours: 24, maxHours: 120, species: ['dog'] },
    'RULE-NB-1': { maxAnimals: 5 },
  };
  const rules: Record<string, Json> = {};
  for (const code of RULE_CODES) {
    rules[code] = {
      params: params[code] ?? {},
      title: { fr: `Titre ${code}`, en: `Title ${code}` },
      text: { fr: `Texte ${code}`, en: `Text ${code}` },
      legalBasis: [{ citation: { fr: 'Règlement', en: 'Regulation' }, celex: '32013R0576' }],
      links: [],
      lastVerified: { date: '2026-11-02', source: 'EUR-Lex 2026/133' },
    };
  }
  return {
    schemaVersion: 1,
    packId: 'eu-internal',
    engineMajor: 1,
    effectiveFrom: '2026-06-01',
    coverage: {
      origins: ['FR'],
      destinations: ['IE'],
      notCoveredLink: {
        label: { fr: 'Voyager avec un animal', en: 'Travelling with pets' },
        url: 'https://food.ec.europa.eu/animals/movement-pets_en',
      },
    },
    countryZones: { IE: 'Europe/Dublin' },
    rules,
    nationalNotes: [],
  };
};

function verification(codes: readonly string[]): Json {
  const out: Json = {};
  for (const code of codes) {
    out[code] = {
      date: '2026-11-02',
      byName: 'Camille',
      source: 'EUR-Lex 2026/133',
      origin: 'content',
    };
  }
  return out;
}

export function publishedView(version: string, state: string, overrides: Json = {}): Json {
  return {
    version,
    status: 'published',
    state,
    basedOn: 'seed',
    content: {
      ...rulesContent(),
      effectiveFrom: state === 'scheduled' ? '2027-03-01' : '2026-06-01',
    },
    contentSha256: SHA,
    verification: verification(['RULE-RAB-3', 'RULE-ID-1']),
    publishedAt: '2026-06-01T08:00:00Z',
    publishedByName: 'Camille',
    withFailures: false,
    rowVersion: 3,
    ...overrides,
  };
}

export const DRAFT_VERSION = '2026.2';

export function draftViewDoc(overrides: Json = {}): Json {
  return {
    version: DRAFT_VERSION,
    status: 'draft',
    state: 'draft',
    basedOn: '2026.1',
    content: rulesContent(),
    contentSha256: SHA,
    verification: {},
    rowVersion: 2,
    ...overrides,
  };
}

export function overviewDoc(overrides: Json = {}): Json {
  return {
    packId: 'eu-internal',
    engine: { version: '1.0.0', major: 1 },
    current: '2026.1',
    versions: [
      {
        version: '2027.1',
        effectiveFrom: '2027-03-01',
        publishedAt: '2026-12-01T08:00:00Z',
        publishedByName: 'Camille',
        withFailures: false,
        state: 'scheduled',
      },
      {
        version: '2026.1',
        effectiveFrom: '2026-06-01',
        publishedAt: '2026-06-01T08:00:00Z',
        publishedByName: 'Camille',
        withFailures: false,
        state: 'in_force',
      },
      {
        version: '2025.2',
        effectiveFrom: '2025-01-01',
        publishedAt: '2025-01-01T08:00:00Z',
        publishedByName: 'Alex',
        withFailures: true,
        state: 'superseded',
      },
    ],
    draft: null,
    staleness: {
      sixMonths: [{ ruleCode: 'RULE-ECH-1', lastVerifiedOn: '2026-05-01' }],
      twelveMonths: [{ ruleCode: 'RULE-NB-1', lastVerifiedOn: null }],
    },
    ...overrides,
  };
}

/** The reference run of the draft: 3 cases, one failing and differing from the version in force. */
export function failingRun(): Json {
  return {
    runId: FIXTURE_RUN_ID,
    runAt: '2026-12-29T09:00:00Z',
    contentSha256: SHA,
    engineVersion: '1.0.0',
    comparedWith: '2026.1',
    total: 3,
    passed: 2,
    failed: 1,
    differs: 1,
    results: [
      {
        caseId: 'rab-valid-1',
        title: 'Valid booster',
        kind: 'rabies',
        status: 'passed',
        differs: false,
      },
      {
        caseId: 'rab-wait-21',
        title: 'Waiting 21 days',
        kind: 'rabies',
        status: 'failed',
        differs: true,
        expected: { status: 'valid' },
        actual: { status: 'not_yet_valid' },
      },
      {
        caseId: 'trv-ie-1',
        title: 'Travel to Ireland',
        kind: 'travel',
        status: 'passed',
        differs: false,
      },
    ],
  };
}

export function passingRun(): Json {
  return {
    ...failingRun(),
    passed: 3,
    failed: 0,
    differs: 0,
    results: (failingRun().results as Json[]).map((r) => ({
      caseId: r.caseId,
      title: r.title,
      kind: r.kind,
      status: 'passed',
      differs: false,
    })),
  };
}

export interface RulesFixtureOptions {
  withDraft?: boolean;
  /** The result the draft's "Run the reference cases" will return (default: all cases pass). */
  run?: Json;
}

/**
 * The `/v1/admin/rules*` fixture: the version in force `2026.1`, the scheduled `2027.1`, and optionally the draft
 * `2026.2`. The draft shows `latestRun` only once a run was requested (the mock records the call), as the real API.
 */
export function rulesFixture(
  api: AccountApi,
  options: RulesFixtureOptions = {},
): RulesAdminFixture {
  const draft = draftViewDoc();
  Object.defineProperty(draft, 'latestRun', {
    enumerable: true,
    configurable: true,
    get: () => {
      const ran = api.calls.some((c) => c.method === 'POST' && c.path.endsWith('/runs'));
      const run = fixture.run;
      if (!ran || !run) return undefined;
      return {
        runId: run.runId,
        runAt: run.runAt,
        contentSha256: run.contentSha256,
        passed: run.passed,
        failed: run.failed,
        differs: run.differs,
      };
    },
  });
  const fixture: RulesAdminFixture = {
    overview: overviewDoc(
      options.withDraft
        ? {
            draft: {
              version: DRAFT_VERSION,
              basedOn: '2026.1',
              updatedAt: '2026-12-28T10:00:00Z',
              updatedByName: 'Camille',
            },
          }
        : {},
    ),
    versions: {
      '2026.1': publishedView('2026.1', 'in_force'),
      '2027.1': publishedView('2027.1', 'scheduled', { rowVersion: 1 }),
      ...(options.withDraft ? { [DRAFT_VERSION]: draft } : {}),
    },
    ...(options.run ? { run: options.run } : {}),
  };
  return fixture;
}

/** A staff member (roles as given) with the rules routes on. */
export async function rulesStaff(
  page: Page,
  backend: MockBackend,
  roles: ('admin' | 'support' | 'rules-editor')[],
  lang: Lang,
  options: RulesFixtureOptions = {},
): Promise<SignedIn & { rules: RulesAdminFixture }> {
  const session = await staffWith(page, backend, roles, lang);
  const rules = rulesFixture(session.api, options);
  session.api.rules = rules;
  return { ...session, rules };
}

/** Admin calls of one kind, for body and header assertions. */
export function callsOf(api: AccountApi, method: string, pattern: RegExp): AccountApi['calls'] {
  return api.calls.filter((c) => c.method === method && pattern.test(c.path));
}

/** Answer helper for `rules.nextAnswer`. */
export function validationIssue(
  path: (string | number)[],
  code: string,
  params: Json = {},
): FixtureAnswer {
  return {
    status: 400,
    body: {
      code: 'VALIDATION_FAILED',
      message: 'errors.validationFailed',
      details: { issues: [{ path, code, params }] },
    },
  };
}

export type { Route };
