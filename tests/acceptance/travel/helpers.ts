/**
 * Helpers of the 010 acceptance suites (travel readiness: US-052, US-053, US-054, US-056, 005 US-018 "Trips") [T038].
 * Written now, RUN in T044 (CL-28). Opt-in: RUN_ACCEPTANCE=1 (the suites skip cleanly without it).
 *
 * Environment the suites need (all shared with the 004 to 009 suites, nothing new):
 *   RUN_ACCEPTANCE=1, SMOKE_API_URL, SMOKE_WEB_URL, AWS_REGION, ACCEPTANCE_EMAIL_BASE (a `qa@example.com`-style QA
 *   mailbox, plus-addressed per user, never a real address), and optionally ACCEPTANCE_CODE_SOURCE, ACCEPTANCE_CODE_FILE,
 *   ACCEPTANCE_USER_POOL_ID, ACCEPTANCE_WEB_CLIENT_ID, ACCEPTANCE_TABLE_NAME (see tests/support/env.ts).
 *
 * Sign-ups per run: target 0. The suites reuse the ONE main user of the run (shared state file, `startMain`: it signs up
 * only when no earlier 004 to 009 suite left that user, so at most 1) and its fixed pet "Rex" (never deleted). No staff
 * user, no second user (the foreign-account 404 is the cross-account suite of T036). Never more than 2 users per run.
 *
 * Data: every date is relative to the run date. Every trip, record and pet a suite creates is deleted in its afterAll
 * (`TripTracker`, `tracker`, `deletePetsQuietly`). No rules version is published (CL-28). Every suite refuses a table whose
 * name has no `-dev-` (`assertDevTable`). Every request has a timeout (the `api` client: 30 s) and every poll is bounded
 * (<= 2 min per step, `STEP_TIMEOUT_MS`). Never run in CI, never on prod.
 *
 * Local comparison: `localEvaluate` runs the same facts (Rex or Max read through the API) through the rules engine with
 * the bundled seed content (the content of the dev baseline `2026.1`) and the suites assert the service answered the same
 * overall status, items, reasons and deadlines (`expectMatchesLocal`), the 009 pattern.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildChecklist,
  evaluateTravel,
  rabiesEvaluatorFor,
  worstStatus,
  type ChecklistItem as EngineChecklistItem,
  type EngineVersion,
  type TravelFacts,
  type TravelPetFacts,
  type Trip,
} from '@truffe-pet-health/rules-engine';
import {
  TravelCheckResultSchema,
  TravelPlanViewSchema,
  type TravelCheckResult,
  type TravelPlanView,
} from '@truffe-pet-health/shared/api/travel';
import { passportStatus } from '@truffe-pet-health/shared/pets/passport';
import {
  RulesVersionContentSchema,
  type RulesVersionContent,
} from '@truffe-pet-health/shared/rules/version';
import { TRAVEL_LIMITS } from '@truffe-pet-health/shared/travel/limits';
import { expect } from 'vitest';

import {
  ZONE,
  api,
  getPet,
  getRecord,
  ifMatch,
  listRecords,
  plus,
  sleep,
  todayOf,
  token,
  type ApiResult,
  type ErrBody,
  type IdentityRuntime,
  type PetsSuite,
} from '../records/helpers.ts';

export * from '../records/helpers.ts';

// ---------------------------------------------------------------------------------------------------------
// Constants and guards
// ---------------------------------------------------------------------------------------------------------

/** Longest allowed step (a request series or a poll): 2 minutes. Used as the per-test timeout of every `it`. */
export const STEP_TIMEOUT_MS = 120_000;
/** US-054 notification poll (the stream re-evaluator): bounded, under the 2-minute step limit. */
export const NOTIFY_POLL_TIMEOUT_MS = 100_000;
export const NOTIFY_POLL_INTERVAL_MS = 3_000;
/** The correct ULID shape of a pet or a trip that does not exist. */
export const UNKNOWN_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

/** Dev guard: the suites write trips and records, so they refuse any table that is not a dev one (ADR-0016). */
export function assertDevTable(rt: IdentityRuntime): void {
  if (!rt.tableName.includes('-dev-'))
    throw new Error(
      `Refusing to run: table "${rt.tableName}" has no "-dev-" (the 010 acceptance writes trips and records).`,
    );
}

export const parisToday = (): string => todayOf(ZONE);

export interface TravelErr extends ErrBody {
  message?: string;
}
export type TRes<T> = ApiResult<T & TravelErr>;

// ---------------------------------------------------------------------------------------------------------
// Hourly call budget (travel-check-sub 60/hour; the write scope is bounded too)
// ---------------------------------------------------------------------------------------------------------

const BUDGET_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-010-budget.json', import.meta.url),
);
export const TRAVEL_BUDGET = { check: 45, write: 40 } as const;

interface BudgetState {
  since: number;
  check: number;
  write: number;
}

/** Counts one rate-limited call (accepted or refused) for the hour and throws when the run would pass the budget. */
export function spend(kind: keyof typeof TRAVEL_BUDGET, label: string): number {
  let state: BudgetState = { since: Date.now(), check: 0, write: 0 };
  if (existsSync(BUDGET_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(BUDGET_FILE, 'utf8')) as BudgetState;
      if (Date.now() - saved.since < 3_600_000) state = saved;
    } catch {
      // a corrupt counter starts again
    }
  }
  if (state[kind] + 1 > TRAVEL_BUDGET[kind])
    throw new Error(
      `Travel ${kind} budget exhausted (${TRAVEL_BUDGET[kind]} per hour); refused "${label}".`,
    );
  state = { ...state, [kind]: state[kind] + 1 };
  mkdirSync(dirname(BUDGET_FILE), { recursive: true });
  writeFileSync(BUDGET_FILE, JSON.stringify(state), 'utf8');
  return state[kind];
}

// ---------------------------------------------------------------------------------------------------------
// Time zones without a dependency (Intl): instants, wall clocks, offsets
// ---------------------------------------------------------------------------------------------------------

/** Offset of `zone` at the instant `ms`, in minutes east of UTC. */
export function offsetMinutes(ms: number, zone: string): number {
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(ms))
      .find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const m = /GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?$/.exec(name);
  if (m === null || m[1] === undefined) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? '0'));
}

/** `YYYY-MM-DD` and `HH:MM` of the instant in `zone`. */
export function wallOf(ms: number, zone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
  };
}

/** Instant (ms) of the wall clock `date` `time` in `zone` (a nonexistent or ambiguous time is not used by the suites). */
export function instantOf(date: string, time: string, zone: string): number {
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const first = offsetMinutes(wall, zone);
  const ms = wall - first * 60_000;
  const second = offsetMinutes(ms, zone);
  return second === first ? ms : wall - second * 60_000;
}

const offsetText = (ms: number, zone: string): string => {
  const o = offsetMinutes(ms, zone);
  const a = Math.abs(o);
  return `${o < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
};

/**
 * Entry `hoursAhead` hours after now, rounded UP to the next quarter hour, as a wall clock in `zone` (the dev notes of
 * US-054: "30 hours after the run, rounded to the next quarter hour"). Returns the instant too.
 */
export function entryAhead(
  hoursAhead: number,
  zone: string,
  now = Date.now(),
): { ms: number; date: string; time: string } {
  const quarter = 15 * 60_000;
  const ms = Math.ceil((now + hoursAhead * 3_600_000) / quarter) * quarter;
  return { ms, ...wallOf(ms, zone) };
}

// ---------------------------------------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------------------------------------

export interface TripInput {
  petIds: string[];
  origin: string;
  destination: string;
  directFromOrigin?: boolean;
  entryDate: string;
  entryTime?: string | null;
  returnDate?: string | null;
}

export const tripKey = (s: PetsSuite, label: string): string =>
  `t10-${s.runId}-${label}-${Date.now().toString(36)}`.slice(0, 64);

/** `GET /v1/travel/coverage` (cached 5 minutes by the client: not counted by the budget). */
export const getCoverage = (s: PetsSuite, date?: string): Promise<ApiResult<unknown>> =>
  api(s.rt, 'GET', `/v1/travel/coverage${date === undefined ? '' : `?date=${date}`}`, {
    token: token(s),
  });

/** `POST /v1/travel-checks` (nothing stored). */
export function quickCheck(s: PetsSuite, input: Record<string, unknown>): Promise<TRes<unknown>> {
  spend('check', 'POST /v1/travel-checks');
  return api<TravelErr>(s.rt, 'POST', '/v1/travel-checks', { token: token(s), body: input });
}

export async function checkOk(s: PetsSuite, input: TripInput): Promise<TravelCheckResult> {
  const res = await quickCheck(s, { ...input });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TravelCheckResultSchema.parse(res.body);
}

export const planPath = (tripId: string, suffix = ''): string =>
  `/v1/travel-plans/${tripId}${suffix}`;

export function createPlanRaw(
  s: PetsSuite,
  name: string,
  input: TripInput,
  label = 'plan',
): Promise<TRes<unknown>> {
  spend('write', `POST /v1/travel-plans ${label}`);
  return api<TravelErr>(s.rt, 'POST', '/v1/travel-plans', {
    token: token(s),
    body: { name, ...input },
    headers: { 'idempotency-key': tripKey(s, label) },
  });
}

export const getPlanRaw = (
  s: PetsSuite,
  tripId: string,
  lang?: 'fr' | 'en',
): Promise<TRes<unknown>> =>
  api<TravelErr>(s.rt, 'GET', `${planPath(tripId)}${lang === undefined ? '' : `?lang=${lang}`}`, {
    token: token(s),
  });

export async function getPlan(s: PetsSuite, tripId: string): Promise<TravelPlanView> {
  const res = await getPlanRaw(s, tripId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TravelPlanViewSchema.parse(res.body);
}

export function putPlanRaw(
  s: PetsSuite,
  tripId: string,
  name: string,
  input: TripInput,
  version: number,
): Promise<TRes<unknown>> {
  spend('write', `PUT ${planPath(tripId)}`);
  return api<TravelErr>(s.rt, 'PUT', planPath(tripId), {
    token: token(s),
    body: { name, ...input },
    headers: ifMatch(version),
  });
}

export function deletePlanRaw(
  s: PetsSuite,
  tripId: string,
  version: number,
): Promise<TRes<unknown>> {
  spend('write', `DELETE ${planPath(tripId)}`);
  return api<TravelErr>(s.rt, 'DELETE', planPath(tripId), {
    token: token(s),
    headers: ifMatch(version),
  });
}

export const listPlansRaw = (
  s: PetsSuite,
  scope: 'upcoming' | 'past',
  cursor?: string,
): Promise<
  TRes<{ items: { tripId: string; [k: string]: unknown }[]; nextCursor: string | null }>
> =>
  api(
    s.rt,
    'GET',
    `/v1/travel-plans?scope=${scope}${cursor === undefined ? '' : `&cursor=${cursor}`}`,
    {
      token: token(s),
    },
  );

/** Every tripId of a scope (at most 5 pages: bounded). */
export async function listTripIds(s: PetsSuite, scope: 'upcoming' | 'past'): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const res = await listPlansRaw(s, scope, cursor);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    ids.push(...res.body.items.map((i) => i.tripId));
    if (res.body.nextCursor === null || res.body.nextCursor === undefined) break;
    cursor = res.body.nextCursor;
  }
  return ids;
}

export interface StoredResultBrief {
  trigger: string;
  overall: string;
  evaluatedAt: string;
  resultHash: string;
  rules: { version: string } | null;
}

export async function listResults(s: PetsSuite, tripId: string): Promise<StoredResultBrief[]> {
  const res = await api<{ items: StoredResultBrief[] }>(s.rt, 'GET', planPath(tripId, '/results'), {
    token: token(s),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.items;
}

export function postDeadlineReminders(
  s: PetsSuite,
  tripId: string,
  proposalIds: string[],
  label: string,
): Promise<TRes<{ created: ReminderRef[]; existing: ReminderRef[]; proposals: unknown[] }>> {
  spend('write', `POST deadline-reminders ${label}`);
  return api(s.rt, 'POST', planPath(tripId, '/deadline-reminders'), {
    token: token(s),
    body: { proposalIds },
    headers: { 'idempotency-key': tripKey(s, label) },
  });
}

export interface ReminderRef {
  seriesId: string;
  petId: string;
  kind: 'trip' | 'trip_deadline';
  proposalId?: string;
  dueDate: string;
}

// ---------------------------------------------------------------------------------------------------------
// Trip tracker: every trip a suite created is deleted at the end (never throws)
// ---------------------------------------------------------------------------------------------------------

export interface TripTracker {
  /** POST a plan (201 expected, paced >= 3 s) and remember it for the cleanup. */
  create(name: string, input: TripInput, label: string): Promise<TravelPlanView>;
  track(tripId: string): void;
  forget(tripId: string): void;
  /** Deletes every tracked trip (404 = already gone). */
  cleanup(): Promise<void>;
}

export function tripTracker(s: PetsSuite): TripTracker {
  const ids: string[] = [];
  return {
    async create(name, input, label) {
      await sleep(3_000);
      const res = await createPlanRaw(s, name, input, label);
      if (res.status !== 201 && res.status !== 200)
        throw new Error(`Trip create answered ${res.status}: ${JSON.stringify(res.body)}`);
      const view = TravelPlanViewSchema.parse(res.body);
      ids.push(view.tripId);
      return view;
    },
    track: (tripId) => void ids.push(tripId),
    forget: (tripId) => {
      const i = ids.indexOf(tripId);
      if (i >= 0) ids.splice(i, 1);
    },
    async cleanup() {
      for (const id of [...ids].reverse()) {
        try {
          const got = await getPlanRaw(s, id);
          if (got.status === 404) continue;
          const view = TravelPlanViewSchema.parse(got.body);
          const res = await deletePlanRaw(s, id, view.version);
          if (res.status !== 204 && res.status !== 404)
            console.error(`[T038] trip ${id} deletion answered ${res.status}`);
        } catch (e) {
          console.error(`[T038] trip ${id} cleanup failed: ${(e as Error).message}`);
        }
      }
      ids.length = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Pets of the suites ("Max": no rabies record, deleted at the end)
// ---------------------------------------------------------------------------------------------------------

export interface TravelPet {
  petId: string;
  name: string;
}

/** Creates a dog with a birth date two years back and NO rabies record (one POST, paced). */
export async function createPlainDog(s: PetsSuite, name: string): Promise<TravelPet> {
  await sleep(2_000);
  const res = await api<{ pet: { petId: string } } & TravelErr>(s.rt, 'POST', '/v1/pets', {
    token: token(s),
    body: { name, species: 'dog', birthDate: { date: plus(parisToday(), -730) } },
    headers: { 'idempotency-key': tripKey(s, `pet-${name.slice(0, 8)}`) },
  });
  if (res.status !== 201)
    throw new Error(
      `Creation of the pet ${name} answered ${res.status} ${JSON.stringify(res.body)}`,
    );
  s.petIds.push(res.body.pet.petId);
  await sleep(2_000);
  return { petId: res.body.pet.petId, name };
}

/** Deletes the pets a suite created (never "Rex"). Never throws. */
export async function deletePetsQuietly(
  s: PetsSuite | undefined,
  pets: readonly TravelPet[],
): Promise<void> {
  if (s === undefined) return;
  for (const p of pets) {
    try {
      const res = await api(s.rt, 'POST', `/v1/pets/${p.petId}/deletion`, {
        token: token(s),
        body: { confirmName: p.name },
      });
      if (res.status >= 300) console.error(`[T038] pet ${p.name} deletion answered ${res.status}`);
    } catch (e) {
      console.error(`[T038] pet deletion failed: ${(e as Error).message}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------
// Local engine run on the same facts
// ---------------------------------------------------------------------------------------------------------

let seedCache: RulesVersionContent | undefined;

/** The bundled seed (content of the dev baseline `2026.1`), every rule last verified today. */
export function seedContent(today: string): RulesVersionContent {
  if (seedCache === undefined) {
    const require = createRequire(import.meta.url);
    const root = dirname(require.resolve('@truffe-pet-health/rules-engine/package.json'));
    seedCache = RulesVersionContentSchema.parse(
      JSON.parse(readFileSync(join(root, 'seed', 'eu-internal-2026.1.json'), 'utf8')),
    );
  }
  const next = structuredClone<RulesVersionContent>(seedCache);
  for (const rule of Object.values(next.rules))
    rule.lastVerified = { date: today, source: 'local' };
  return next;
}

type Rec = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

function birthFact(pet: Rec): TravelPetFacts['birthDate'] {
  const b = pet.birthDate;
  if (typeof b === 'string') return b;
  if (b !== null && typeof b === 'object') {
    const o = b as Rec;
    if (typeof o.date === 'string') return o.date;
    if (typeof o.month === 'string') return { month: o.month, approximate: true };
  }
  return null;
}

/**
 * Facts of one pet as the service reads them (AP-74), rebuilt from the public API: the pet and its identification, the
 * passport model, the rabies vaccinations and the echinococcus treatments (zone of the record, else the profile zone).
 * Reads are bounded (3 pages of the timeline, at most 60 records).
 */
export async function localPetFacts(
  s: PetsSuite,
  petId: string,
  today: string,
): Promise<TravelPetFacts> {
  const got = await getPet(s, petId);
  expect(got.status).toBe(200);
  const pet = got.body.pet as Rec;
  const ident = got.body.identification as Rec | undefined;
  const passport = got.body.passport as Rec | undefined;
  const vaccinations: TravelPetFacts['vaccinations'] = [];
  const treatments: TravelPetFacts['echinococcusTreatments'] = [];
  let cursor: string | undefined;
  let read = 0;
  for (let page = 0; page < 3; page += 1) {
    const list = await listRecords(s, petId, {
      limit: 50,
      ...(cursor === undefined ? {} : { cursor }),
    });
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    for (const item of list.body.items) {
      if ((item.category !== 'vaccination' && item.category !== 'antiparasitic') || read >= 60)
        continue;
      read += 1;
      const rec = await getRecord(s, petId, item.recordId);
      const r = rec.body as Rec;
      if (item.category === 'vaccination') {
        const valences = Array.isArray(r.valences) ? (r.valences as string[]) : [];
        if (!valences.includes('rabies')) continue;
        const cls = (r.rabiesClassification as Rec | undefined)?.value;
        vaccinations.push({
          recordId: item.recordId.toLowerCase(),
          date: String(r.date),
          ...(str(r.validFrom) === undefined ? {} : { validFrom: str(r.validFrom)! }),
          ...(str(r.validUntil) === undefined ? {} : { validUntil: str(r.validUntil)! }),
          ...(typeof cls === 'string'
            ? {
                rabiesClassification: cls as NonNullable<
                  TravelPetFacts['vaccinations'][number]['rabiesClassification']
                >,
              }
            : {}),
        });
      } else if (r.type === 'echinococcus' && str(r.time) !== undefined) {
        const zone = str(r.timeZone) ?? ZONE;
        treatments.push({
          administeredAt: new Date(instantOf(String(r.date), String(r.time), zone))
            .toISOString()
            .replace('.000Z', 'Z'),
          byVet: r.administeredBy === 'vet',
        });
      }
    }
    cursor = list.body.nextCursor ?? undefined;
    if (cursor === undefined) break;
  }
  const model =
    passport === undefined
      ? null
      : {
          model: passportStatus(
            {
              issueDate: str(passport.issueDate),
              modelOverride: passport.modelOverride === 'older-unknown' ? 'older-unknown' : null,
            },
            today,
          ).model as NonNullable<TravelPetFacts['passport']>['model'],
          ...(str(passport.issueDate) === undefined ? {} : { issuedOn: str(passport.issueDate)! }),
        };
  const category = pet.frenchCategory;
  return {
    petId: petId.toLowerCase(),
    species: (str(pet.species) ?? 'dog') as TravelPetFacts['species'],
    birthDate: birthFact(pet),
    identification:
      ident === undefined || (ident.type !== 'microchip' && ident.type !== 'tattoo')
        ? null
        : { type: ident.type, date: str(ident.date) ?? null },
    vaccinations,
    passport: model,
    echinococcusTreatments: treatments,
    ...(category === 1 || category === 2 ? { frenchCategory: category } : {}),
  };
}

export interface ProjectedItem {
  item: string;
  status: string;
  reason: string;
  deadlines: string[];
}
export interface Projected {
  overall: string;
  tripItems: ProjectedItem[];
  pets: { petId: string; overall: string; items: ProjectedItem[] }[];
  entryAt: string | null;
}

const lastSegment = (key: string): string => key.slice(key.lastIndexOf('.') + 1);
const deadlineText = (d: {
  kind: string;
  at?: string | undefined;
  date?: string | undefined;
}): string => `${d.kind}:${d.at ?? d.date ?? ''}`;

/** What the suites compare: overall, items (kind, status, reason, deadlines) and the entry instant. */
export function projectApi(r: TravelCheckResult): Projected {
  const item = (i: TravelCheckResult['tripItems'][number]): ProjectedItem => ({
    item: i.item,
    status: i.status,
    reason: i.reasonKey,
    deadlines: i.deadlines.map(deadlineText).sort(),
  });
  return {
    overall: r.overall,
    tripItems: r.tripItems.filter((i) => i.status !== 'not_required').map(item),
    pets: r.pets.map((p) => ({
      petId: p.petId.toLowerCase(),
      overall: p.overall,
      items: p.items.filter((i) => i.status !== 'not_required').map(item),
    })),
    entryAt: r.entry?.at ?? null,
  };
}

export interface LocalArgs {
  content: RulesVersionContent;
  version: string;
  pets: TravelPetFacts[];
  trip: TripInput;
  today: string;
}

/** The engine, on the same facts and trip, with the seed content: what the service must answer. */
export function localEvaluate(a: LocalArgs): Projected {
  const { content, trip } = a;
  const zone = content.countryZones[trip.destination];
  const time = trip.entryTime ?? TRAVEL_LIMITS.defaultEntryTime;
  const engineTrip: Trip = {
    originCountry: trip.origin,
    destinationCountry: trip.destination,
    entryLocal: '',
    directMovementFrom: trip.directFromOrigin === false ? null : trip.origin,
    exitDate: trip.returnDate ?? null,
  };
  if (zone !== undefined) {
    const ms = instantOf(trip.entryDate, time, zone);
    engineTrip.entryLocal = `${trip.entryDate}T${time}:00${offsetText(ms, zone)}`;
  }
  const version: EngineVersion = {
    packId: 'eu-internal',
    version: a.version,
    selection: 'effective',
    effectiveFrom: content.effectiveFrom,
    content,
  };
  const facts: TravelFacts = { pets: a.pets, trip: engineTrip };
  const result = evaluateTravel(facts, content, {
    today: a.today,
    rabies: rabiesEvaluatorFor(version, a.today),
  });
  const checklist = buildChecklist(result, facts, content);
  if (checklist.overall === 'not_covered' || result.entry === null)
    return { overall: 'not_covered', tripItems: [], pets: [], entryAt: null };
  const item = (i: EngineChecklistItem): ProjectedItem => ({
    item: i.item,
    status: i.status,
    reason: lastSegment(i.reasonKey),
    deadlines: i.deadlines
      .map((d) =>
        deadlineText({
          kind: d.kind,
          at: 'at' in d ? d.at : undefined,
          date: 'date' in d ? d.date : undefined,
        }),
      )
      .sort(),
  });
  return {
    overall: checklist.overall,
    tripItems: checklist.trip.filter((i) => i.status !== 'not_required').map(item),
    pets: checklist.pets.map((p) => ({
      petId: p.petId,
      overall: worstStatus(p.items.map((i) => i.status)),
      items: p.items.filter((i) => i.status !== 'not_required').map(item),
    })),
    entryAt: result.entry.at,
  };
}

/** Asserts the service answer equals the local engine run on the same facts (overall, items, deadlines, entry). */
export function expectMatchesLocal(api_: TravelCheckResult, local: Projected): void {
  expect(projectApi(api_)).toEqual(local);
}

/** Rabies validity of a pet on a date, from the local engine (for the dates of the stay scenarios). */
export function localRabies(
  content: RulesVersionContent,
  version: string,
  pet: TravelPetFacts,
  date: string,
  today: string,
): { status: string; validUntil?: string | undefined } {
  const ev = rabiesEvaluatorFor(
    {
      packId: 'eu-internal',
      version,
      selection: 'effective',
      effectiveFrom: content.effectiveFrom,
      content,
    },
    today,
  )(pet, date);
  return { status: ev.status, validUntil: ev.validUntil };
}

/** Standard trip shapes, all relative to the run date. */
export function franceTo(
  destination: string,
  petIds: string[],
  entryDate: string,
  over: Partial<TripInput> = {},
): TripInput {
  return { petIds, origin: 'FR', destination, entryDate, ...over };
}

/** `n` distinct, well-formed pet ids that do not exist (the 11-pet validation). */
export const fakeIds = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `01ARZ3NDEKTSV4RRFFQ69G5FA${'0123456789ABCDEF'[i]}`);
