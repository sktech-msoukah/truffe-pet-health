// Shared setup of the 010 travel e2e specs [US-052] [US-053] [US-054] [US-056] [FR-046] (T037): synthetic trips, plan
// views, check results and a recorder for the write operations (create, update, delete, deadline reminders) on top of
// `installTravelApi`. The later route wins, so these handlers run first and fall back for everything else.
import type { Page, Route } from '@playwright/test';
import { rid, shiftDay } from './health-api.ts';
import { addPets, signInWithHealth, type HealthSession } from './health-setup.ts';
import { API_ORIGIN, type Lang, type MockBackend } from './mock-cognito.ts';
import { installTravelApi, type TravelApi } from './travel-api.ts';

export const TRIP_ID = rid(71);
export const TRIP_ID_2 = rid(72);
export const TRIP_ID_3 = rid(73);

export function entryOf(today: string): { date: string; at: string } {
  const date = shiftDay(today, 40);
  return { date, at: `${date}T10:00:00Z` };
}

export function rule(code: string, stale = false): Record<string, unknown> {
  return {
    code,
    version: '2026.1',
    lastVerifiedOn: '2026-11-10',
    stale,
    citations: ['Regulation (EU) 576/2013, Annex III'],
    links: [{ label: 'EUR-Lex 576/2013', url: 'https://eur-lex.europa.eu/eli/reg/2013/576/oj' }],
  };
}

type Item = Record<string, unknown>;

export const passItem = (item: string, ruleCode: string): Item => ({
  item,
  ruleCode,
  status: 'pass',
  reasonKey: 'pass',
  params: {},
  deadlines: [],
  actions: [],
});

/** A result with the three statuses of the checklist: pass, action_needed (with a stale rule) and a warning. */
export function checkResult(
  petId: string,
  today: string,
  overall = 'action_needed',
  stale = true,
): Record<string, unknown> {
  const entry = entryOf(today);
  const windowStart = `${shiftDay(today, 38)}T10:00:00Z`;
  const windowEnd = `${shiftDay(today, 39)}T10:00:00Z`;
  return {
    evaluatedAt: `${today}T09:30:00Z`,
    overall,
    reason: null,
    entry: { at: entry.at, localDate: entry.date, zone: 'Europe/Dublin' },
    rules: {
      packId: 'eu-internal',
      version: '2026.1',
      selection: 'effective',
      effectiveFrom: '2026-04-22',
      lastVerifiedOn: '2026-11-10',
      stale,
      staleRules: stale ? ['RULE-ECH-1'] : [],
    },
    tripItems: [passItem('count', 'RULE-TRV-2')],
    pets: [
      {
        petId,
        overall,
        items: [
          passItem('identification', 'RULE-ID-1'),
          {
            item: 'rabies_return',
            ruleCode: 'RULE-RAB-5',
            status: 'action_needed',
            reasonKey: 'rabies_expires_during_stay',
            params: { validUntil: shiftDay(today, 45) },
            deadlines: [],
            actions: ['discuss_with_vet'],
            warning: 'rabies_expires_during_stay',
          },
          {
            item: 'echinococcus',
            ruleCode: 'RULE-ECH-1',
            status: 'action_needed',
            reasonKey: 'missing',
            params: { windowStart, windowEnd },
            deadlines: [
              { kind: 'window_start', at: windowStart },
              { kind: 'window_end', at: windowEnd },
            ],
            actions: ['record_treatment', 'discuss_with_vet'],
            rule: rule('RULE-ECH-1', stale),
          },
          {
            item: 'passport',
            ruleCode: 'RULE-PSP-1',
            status: 'fail',
            reasonKey: 'missing',
            params: {},
            deadlines: [],
            actions: ['add_passport'],
          },
          {
            item: 'young',
            ruleCode: 'RULE-YNG-1',
            status: 'cannot_determine',
            reasonKey: 'within_wait',
            params: { validFrom: shiftDay(today, 50), waitingDays: 21 },
            deadlines: [],
            actions: [],
          },
          {
            item: 'species',
            ruleCode: 'RULE-TRV-1',
            status: 'not_required',
            reasonKey: 'pass',
            params: {},
            deadlines: [],
            actions: [],
          },
        ],
      },
    ],
    nationalNotes: [],
    notCoveredLink: null,
  };
}

export function notCoveredResult(today: string): Record<string, unknown> {
  return {
    evaluatedAt: `${today}T09:30:00Z`,
    overall: 'not_covered',
    reason: null,
    entry: null,
    rules: null,
    tripItems: [],
    pets: [],
    nationalNotes: [],
    notCoveredLink: { label: 'EU travel rules', url: 'https://food.ec.europa.eu/' },
  };
}

export function planSummary(
  petId: string,
  today: string,
  tripId: string,
  name: string,
  overall: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const entry = entryOf(today);
  return {
    tripId,
    name,
    petIds: [petId],
    origin: 'FR',
    destination: 'IE',
    directFromOrigin: true,
    entryDate: entry.date,
    entryTime: '10:00',
    entryZone: 'Europe/Dublin',
    entryAt: entry.at,
    returnDate: shiftDay(entry.date, 14),
    latest: {
      evaluatedAt: `${today}T09:30:00Z`,
      overall,
      reason: null,
      rulesVersion: '2026.1',
      stale: false,
    },
    version: 1,
    ...extra,
  };
}

export const PROPOSAL_OPEN = 'ABCDEFGHJKMNPQRS';
export const PROPOSAL_CLOSE = 'TVWXYZ0123456789';

export function proposals(petId: string, today: string, createdClose = false): Item[] {
  return [
    {
      proposalId: PROPOSAL_OPEN,
      kind: 'ech_window_opens',
      petId,
      title: 'Echinococcus treatment window opens',
      dueDate: shiftDay(today, 38),
      dueTime: '10:00',
      at: `${shiftDay(today, 38)}T10:00:00Z`,
      leadDays: [1],
      created: false,
    },
    {
      proposalId: PROPOSAL_CLOSE,
      kind: 'ech_window_closes_soon',
      petId,
      title: 'Echinococcus treatment window closes soon',
      dueDate: shiftDay(today, 39),
      dueTime: null,
      leadDays: [1],
      created: createdClose,
      ...(createdClose ? { seriesId: rid(75) } : {}),
    },
  ];
}

export function planView(
  petId: string,
  today: string,
  tripId = TRIP_ID,
  name = 'Summer in Ireland',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ...planSummary(petId, today, tripId, name, 'action_needed'),
    result: checkResult(petId, today),
    deadlineProposals: proposals(petId, today),
    reminders: [],
    defaultReminder: { seriesId: rid(76), petId, matchesEntry: true, deleted: false },
    pets: [{ petId, name: 'Rex', species: 'dog', status: 'active' }],
    ...extra,
  };
}

export function dashboardTrips(
  petId: string,
  today: string,
  total = 3,
): { trips: Record<string, unknown>[]; tripsTotal: number } {
  const entry = entryOf(today);
  const trip = (
    tripId: string,
    name: string,
    overall: string,
    stale = false,
  ): Record<string, unknown> => ({
    tripId,
    name,
    destination: 'IE',
    entryDate: entry.date,
    entryTime: '10:00',
    returnDate: shiftDay(entry.date, 14),
    overall,
    evaluatedAt: `${today}T09:30:00Z`,
    petIds: [petId],
    stale,
  });
  return {
    trips: [
      trip(TRIP_ID, 'Summer in Ireland', 'action_needed', true),
      trip(TRIP_ID_2, 'Weekend', 'pass'),
      trip(TRIP_ID_3, 'Norway', 'cannot_determine'),
    ],
    tripsTotal: total,
  };
}

/** Sets the dashboard document of the session with `trips` and the rabies card of one pet. */
export function setDashboardTrips(
  session: HealthSession,
  petId: string,
  trips: Record<string, unknown>[],
  tripsTotal: number,
): void {
  session.dashboard.dashboard = {
    today: session.today,
    hasArchivedPets: false,
    pets: [
      {
        petId,
        rabies: { status: 'valid', validUntil: '2027-12-28', daysLeft: 300 },
        overdueCount: 0,
        next: [],
      },
    ],
    needsAttention: [],
    upcoming: [],
    pendingImports: [],
    pendingImportsTotal: 0,
    trips,
    tripsTotal,
  };
}

export interface TripCall {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  headers: Record<string, string>;
}

export interface TripWrites {
  calls: TripCall[];
  callsTo: (method: string, pattern: RegExp) => TripCall[];
  /** Status to answer to the next write instead of success (once), with an optional error body. */
  failNext: { status: number; body: Record<string, unknown> } | null;
  /** The plan returned by create and update (default: a copy of the trip view). */
  saved: Record<string, unknown> | null;
  /** Answer of `POST .../deadline-reminders` (default: all asked proposals created). */
  remindersAnswer: ((ids: string[]) => Record<string, unknown>) | null;
}

/** Records and answers the write operations of the 010 API; reads fall back to `installTravelApi`. */
export async function installTripWrites(
  page: Page,
  defaultPlan: Record<string, unknown>,
): Promise<TripWrites> {
  const writes: TripWrites = {
    calls: [],
    callsTo: (method, pattern) =>
      writes.calls.filter((c) => c.method === method && pattern.test(c.path)),
    failNext: null,
    saved: null,
    remindersAnswer: null,
  };
  const origin = API_ORIGIN.replace(/[.]/g, '[.]');
  await page.route(new RegExp(`^${origin}/v1/travel-plans([/][^?]*)?([?].*)?$`), async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'GET' || method === 'OPTIONS') return route.fallback();
    const url = new URL(request.url());
    let body: Record<string, unknown> | null = null;
    try {
      body = request.postDataJSON() as Record<string, unknown> | null;
    } catch {
      body = null;
    }
    writes.calls.push({ method, path: url.pathname, body, headers: request.headers() });
    const headers = {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
      'content-type': 'application/json',
    };
    const reply = (status: number, payload: unknown): Promise<void> =>
      route.fulfill({ status, headers, body: JSON.stringify(payload) });
    if (writes.failNext) {
      const { status, body: failure } = writes.failNext;
      writes.failNext = null;
      return reply(status, failure);
    }
    if (method === 'POST' && url.pathname.endsWith('/deadline-reminders')) {
      const ids = ((body?.proposalIds as string[] | undefined) ?? []).slice();
      if (writes.remindersAnswer) return reply(200, writes.remindersAnswer(ids));
      return reply(200, {
        created: ids.map((id, i) => ({
          seriesId: rid(80 + i),
          petId: String((defaultPlan.petIds as string[])[0]),
          kind: 'trip_deadline',
          proposalId: id,
          dueDate: String(defaultPlan.entryDate),
          dueTime: null,
        })),
        existing: [],
        proposals: ((defaultPlan.deadlineProposals as Item[] | undefined) ?? []).map((p) => ({
          ...p,
          created: true,
          seriesId: rid(81),
        })),
      });
    }
    if (method === 'DELETE') return route.fulfill({ status: 204, headers });
    if (method === 'POST') return reply(201, writes.saved ?? defaultPlan);
    if (method === 'PUT') return reply(200, writes.saved ?? defaultPlan);
    return route.fallback();
  });
  return writes;
}

export interface TripSession {
  session: HealthSession;
  travel: TravelApi;
  petId: string;
  today: string;
}

/** Signs in with one pet ("Rex", a dog) and the travel mock; trips are added by the spec. */
export async function tripSession(
  page: Page,
  backend: MockBackend,
  lang: Lang,
  petCount = 1,
): Promise<TripSession> {
  const session = await signInWithHealth(page, backend, lang);
  const [rex] = addPets(session, petCount);
  const petId = rex?.petId ?? '';
  const travel = await installTravelApi(page);
  return { session, travel, petId, today: session.today };
}

/** Fulfil a route with JSON (helper for spec overlays). */
export function jsonRoute(route: Route, status: number, body: unknown): Promise<void> {
  const request = route.request();
  return route.fulfill({
    status,
    headers: {
      'access-control-allow-origin': request.headers().origin ?? '*',
      'access-control-expose-headers': 'x-correlation-id,etag',
      vary: 'origin',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}
