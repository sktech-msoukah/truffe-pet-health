/**
 * Helpers of the 005 acceptance suites (health records, dashboard, courses, appointments) [T032].
 * Reuses the 004 harness (tests/acceptance/reminders/helpers.ts, which reuses 003 and 001/002):
 *  - the ONE main user of the run (state file in `.tmp/`, deleted by tests/support/global-teardown-reminders.ts), so a
 *    full run signs up at most once, whether or not the 004 suites run in the same process;
 *  - pets found or created BY A FIXED NAME and never deleted (dogs "Rex" and "Max", cat "Mina", ferret "Furet"), so
 *    005 starts no Step Functions execution (pet purge). `PetsSuite.petIds` stays empty on purpose;
 *  - a tracker that deletes the records (and the stand-alone reminders) a suite created, at the end of the suite;
 *  - paced creates (>= 3 s, shared with the 004 pacing), bounded polls (<= 10 s), route timings for SC-005-003.
 * Dates are relative to today in the owner's zone (CL-26). Never run in CI and never against prod.
 *
 * Extra environment variables (all optional):
 *   ACCEPTANCE_USER_B_TOKEN        access token of the account without pet (US-019, with the cross-account tokens)
 *   ACCEPTANCE_P95_BUDGET_MS       p95 budget of SC-005-003 (default 400)
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CREATE_PACE_MS,
  GSI_POLL_TIMEOUT_MS,
  addDays,
  api,
  entriesOf,
  getSeries,
  idemKey,
  ifMatch,
  mustCreate,
  p95,
  pace,
  pollUntil,
  remKey,
  setStatus,
  sleep,
  subOf,
  todayOf,
  token,
  ZONE,
  type ApiResult,
  type EntryItem,
  type ErrBody,
  type PetsSuite,
  type ReminderInput,
  type SeriesDetailBody,
} from '../reminders/helpers.ts';

export * from '../reminders/helpers.ts';

// ---------------------------------------------------------------------------------------------------------
// Wire types (what the suites read; the contract is specs/005-health-records-dashboard/contracts/openapi.yaml)
// ---------------------------------------------------------------------------------------------------------

export interface LinkedReminderBody {
  seriesId: string;
  kind: 'reminder' | 'dose' | 'appointment';
  state: string;
  managed: boolean;
  nextDueDate?: string;
}

export interface CourseBody {
  state: 'active' | 'ended' | 'stopped';
  stoppedOn?: string;
  stopReason?: string;
  lastDay?: string;
  nextDose?: { occurrenceId: string; dueDate: string; dueTime: string };
  hasRecordedDoses?: boolean;
  doseSeriesId?: string;
}

export interface RecordBody {
  recordId: string;
  petId: string;
  category: 'vaccination' | 'antiparasitic' | 'medication' | 'visit' | 'condition';
  date: string;
  origin: { type: string; importId?: string; confirmedAt?: string };
  documents: unknown[];
  linkedReminders: LinkedReminderBody[];
  warnings: string[];
  rabiesClassification?: { value: string; source: 'user' | 'computed'; provisional: boolean };
  countsForTravel?: boolean;
  course?: CourseBody;
  status?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  [key: string]: unknown;
}

export interface TimelineItemBody {
  recordId: string;
  category: string;
  date: string;
  time?: string;
  title: string;
  subtitle?: string;
  status?: string;
  origin: string;
  hasReminder: boolean;
  updatedAt: string;
  version: number;
}

export interface TimelinePageBody {
  items: TimelineItemBody[];
  nextCursor?: string;
}

export interface DoseBody {
  occurrenceId: string;
  seq: number;
  dueDate: string;
  dueTime: string;
  state: 'given' | 'skipped' | 'due' | 'upcoming' | 'not_recorded' | 'cancelled';
  completedAt?: string;
  skipReason?: string;
  current?: boolean;
  projected: boolean;
  version?: number;
}

export interface DoseListBody {
  recordId: string;
  medication: string;
  dosageText: string;
  today: string;
  items: DoseBody[];
}

export interface HealthStatusBody {
  today: string;
  vaccinations: {
    valence: string;
    otherLabel?: string;
    status: 'up_to_date' | 'expiring' | 'expired' | 'no_end_date';
    validUntil?: string;
    daysLeft?: number;
    recordId: string;
  }[];
  conditions: { recordId: string; name: string; conditionType: string; since?: string }[];
  courses: {
    recordId: string;
    medication: string;
    dosageText: string;
    course: CourseBody;
  }[];
  rabies: { status: string };
}

export interface DashItemBody {
  id: string;
  kind: 'reminder' | 'appointment' | 'dose' | 'course';
  occurrenceId?: string;
  seriesId: string;
  petId: string;
  category: string;
  title: string;
  dosageText?: string;
  dueDate: string;
  dueTime?: string;
  state: string;
  snoozedUntil?: string;
  recordId?: string;
  doseCount?: number;
  projected?: boolean;
  version?: number;
  actions: string[];
}

export interface DashboardBody {
  today: string;
  pets: {
    petId: string;
    rabies: { status: string };
    overdueCount: number;
    next: DashItemBody[];
  }[];
  hasArchivedPets: boolean;
  needsAttention: DashItemBody[];
  upcoming: { weekStart: string; items: DashItemBody[] }[];
  truncated?: boolean;
  trips?: unknown;
  imports?: unknown;
}

// ---------------------------------------------------------------------------------------------------------
// Fixed pets: found or created by name, never deleted
// ---------------------------------------------------------------------------------------------------------

export type FixedPetName = 'Rex' | 'Max' | 'Mina' | 'Furet';
const FIXED_PETS: Record<FixedPetName, 'dog' | 'cat' | 'ferret'> = {
  Rex: 'dog',
  Max: 'dog',
  Mina: 'cat',
  Furet: 'ferret',
};

interface PetListBody {
  items: { petId: string; name: string; species: string; status: string }[];
}

/**
 * Id of the active pet with this fixed name and its species. Reuses an existing one (also an archived one left by an
 * interrupted run: it is reactivated), else creates it (one POST, paced). NEVER deletes a pet.
 */
export async function fixedPet(s: PetsSuite, name: FixedPetName): Promise<string> {
  const species = FIXED_PETS[name];
  const active = await api<PetListBody>(s.rt, 'GET', '/v1/pets', { token: token(s) });
  if (active.status !== 200) throw new Error(`Pet list answered ${active.status}`);
  const found = active.body.items.find((p) => p.name === name && p.species === species);
  if (found !== undefined) return found.petId;
  const archived = await api<PetListBody>(s.rt, 'GET', '/v1/pets?view=archived&limit=50', {
    token: token(s),
  });
  const old =
    archived.status === 200 ? archived.body.items.find((p) => p.name === name) : undefined;
  if (old !== undefined && old.status !== 'deleting') {
    const back = await setStatus(s, old.petId, 'active');
    if (back.status === 200) return old.petId;
  }
  const res = await api<{ pet: { petId: string } }>(s.rt, 'POST', '/v1/pets', {
    token: token(s),
    body: { name, species },
    headers: { 'idempotency-key': idemKey(s, `fx-${name.toLowerCase()}`) },
  });
  if (res.status !== 201)
    throw new Error(`Creation of the fixed pet ${name} answered ${res.status}`);
  await sleep(CREATE_PACE_MS);
  return res.body.pet.petId;
}

// ---------------------------------------------------------------------------------------------------------
// Route timings (SC-005-003, NFR-001)
// ---------------------------------------------------------------------------------------------------------

/** `<repo>/.tmp/acceptance-005-timings.jsonl`: one JSON line per timed call (`.tmp/` is git-ignored). */
export const TIMINGS_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-005-timings.jsonl', import.meta.url),
);
export const P95_BUDGET_MS = Number(process.env.ACCEPTANCE_P95_BUDGET_MS ?? '400');

export function recordTiming(route: string, ms: number): void {
  try {
    mkdirSync(dirname(TIMINGS_FILE), { recursive: true });
    appendFileSync(
      TIMINGS_FILE,
      `${JSON.stringify({ route, ms: Math.round(ms), at: new Date().toISOString() })}\n`,
      'utf8',
    );
  } catch {
    // timings are evidence, never a reason to fail a test
  }
}

/**
 * Calls a read route `samples` times after `warmups` warm-up calls, records every timing, and returns the p95.
 * The caller asserts it against `P95_BUDGET_MS` (400 ms, SC-005-003).
 */
export async function measureRoute(
  route: string,
  call: () => Promise<ApiResult<unknown>>,
  samples = 15,
  warmups = 2,
): Promise<{ p95: number; samples: number[] }> {
  for (let i = 0; i < warmups; i += 1) await call();
  const ms: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const res = await call();
    if (res.status !== 200) throw new Error(`${route} answered ${res.status} while timing`);
    ms.push(res.ms);
    recordTiming(route, res.ms);
  }
  const value = p95(ms);
  console.info(`[T032] SC-005-003 ${route}: p95 ${Math.round(value)} ms over ${samples} calls`);
  return { p95: value, samples: ms };
}

function timed<T>(route: string, res: ApiResult<T>): ApiResult<T> {
  recordTiming(route, res.ms);
  return res;
}

// ---------------------------------------------------------------------------------------------------------
// Records, doses, status, dashboard
// ---------------------------------------------------------------------------------------------------------

export const recordsPath = (petId: string, recordId?: string, suffix = ''): string =>
  `/v1/pets/${petId}/records${recordId === undefined ? '' : `/${recordId}`}${suffix}`;

/** True when the create writes a linked series (booster, recurrence, course, planned visit): paced at >= 3 s. */
export function createsSeries(body: Record<string, unknown>): boolean {
  return (
    body.category === 'medication' ||
    (body.category === 'vaccination' && body.booster !== undefined && body.booster !== null) ||
    (body.category === 'antiparasitic' && body.recurrence !== undefined) ||
    (body.category === 'visit' && body.status === 'planned')
  );
}

/**
 * POST /v1/pets/{petId}/records. A create that writes a series is paced at >= 3 s (shared with the 004 pacing);
 * the others wait 1.2 s (dev table: 8 WCU provisioned).
 */
export async function createRecord(
  s: PetsSuite,
  petId: string,
  body: Record<string, unknown>,
  key = remKey(s, 'rec'),
): Promise<ApiResult<RecordBody & ErrBody>> {
  if (createsSeries(body)) await pace();
  else await sleep(1_200);
  return timed(
    'POST records',
    await api<RecordBody & ErrBody>(s.rt, 'POST', recordsPath(petId), {
      token: token(s),
      body,
      headers: { 'idempotency-key': key },
    }),
  );
}

export const getRecord = async (
  s: PetsSuite,
  petId: string,
  recordId: string,
): Promise<ApiResult<RecordBody & ErrBody>> =>
  timed(
    'GET record',
    await api<RecordBody & ErrBody>(s.rt, 'GET', recordsPath(petId, recordId), {
      token: token(s),
    }),
  );

export const patchRecord = (
  s: PetsSuite,
  petId: string,
  recordId: string,
  version: number,
  body: Record<string, unknown>,
): Promise<ApiResult<RecordBody & ErrBody>> =>
  api<RecordBody & ErrBody>(s.rt, 'PATCH', recordsPath(petId, recordId), {
    token: token(s),
    body,
    headers: ifMatch(version),
  });

export const deleteRecord = (
  s: PetsSuite,
  petId: string,
  recordId: string,
  version: number,
  reminders?: 'cancel' | 'keep',
): Promise<ApiResult<ErrBody>> =>
  api<ErrBody>(
    s.rt,
    'DELETE',
    `${recordsPath(petId, recordId)}${reminders === undefined ? '' : `?reminders=${reminders}`}`,
    { token: token(s), headers: ifMatch(version) },
  );

export const recordAction = (
  s: PetsSuite,
  petId: string,
  recordId: string,
  action: 'stop' | 'complete' | 'cancel',
  version: number,
  body?: Record<string, unknown>,
): Promise<ApiResult<RecordBody & ErrBody>> =>
  api<RecordBody & ErrBody>(s.rt, 'POST', recordsPath(petId, recordId, `/${action}`), {
    token: token(s),
    ...(body !== undefined && { body }),
    headers: ifMatch(version),
  });

export async function listRecords(
  s: PetsSuite,
  petId: string,
  query: Record<string, string | number> = {},
): Promise<ApiResult<TimelinePageBody & ErrBody>> {
  const q = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
  const qs = q.toString();
  return timed(
    'GET records',
    await api<TimelinePageBody & ErrBody>(
      s.rt,
      'GET',
      `${recordsPath(petId)}${qs === '' ? '' : `?${qs}`}`,
      { token: token(s) },
    ),
  );
}

export async function listDoses(
  s: PetsSuite,
  petId: string,
  recordId: string,
  from: string,
  to: string,
): Promise<ApiResult<DoseListBody & ErrBody>> {
  return timed(
    'GET doses',
    await api<DoseListBody & ErrBody>(
      s.rt,
      'GET',
      `${recordsPath(petId, recordId, '/doses')}?from=${from}&to=${to}`,
      { token: token(s) },
    ),
  );
}

export async function healthStatus(
  s: PetsSuite,
  petId: string,
): Promise<ApiResult<HealthStatusBody & ErrBody>> {
  return timed(
    'GET health-status',
    await api<HealthStatusBody & ErrBody>(s.rt, 'GET', `/v1/pets/${petId}/health-status`, {
      token: token(s),
    }),
  );
}

export async function getDashboard(
  s: PetsSuite,
  tokenOverride?: string,
): Promise<ApiResult<DashboardBody & ErrBody>> {
  return timed(
    'GET dashboard',
    await api<DashboardBody & ErrBody>(s.rt, 'GET', '/v1/dashboard', {
      token: tokenOverride ?? token(s),
    }),
  );
}

/** Dashboard polled (<= 10 s, GSI1 reads are eventually consistent) until `predicate` holds. */
export async function waitDashboard(
  s: PetsSuite,
  predicate: (d: DashboardBody) => boolean,
  what: string,
): Promise<DashboardBody> {
  return pollUntil(
    what,
    async () => {
      const res = await getDashboard(s);
      return res.status === 200 && predicate(res.body) ? res.body : undefined;
    },
    GSI_POLL_TIMEOUT_MS,
    1_000,
  );
}

/** Every item of a dashboard response (needs attention, cards, weeks). */
export const allDashItems = (d: DashboardBody): DashItemBody[] => [
  ...d.needsAttention,
  ...d.pets.flatMap((p) => p.next),
  ...d.upcoming.flatMap((w) => w.items),
];

export const doseOccurrenceId = (petId: string, seriesId: string, seq: number): string =>
  `${petId}.${seriesId}.${String(seq).padStart(6, '0')}`;

/** Notification entries of a dose or reminder series of the main user (`NE#<petId>#<seriesId>#...`). */
export async function entriesOfSeries(
  s: PetsSuite,
  petId: string,
  seriesId: string,
): Promise<EntryItem[]> {
  const prefix = `NE#${petId}#${seriesId}#`;
  return (await entriesOf(s.rt, subOf(s))).filter((e) => e.SK.startsWith(prefix));
}

// ---------------------------------------------------------------------------------------------------------
// Dates and zone
// ---------------------------------------------------------------------------------------------------------

/** ISO weekday of a local date (1 = Monday). */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Local date and minutes since midnight of "now" in a zone. */
export function localNow(zone = ZONE): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return { date: todayOf(zone), minutes: hour * 60 + minute };
}

/** Next last Sunday of March (the EU spring-forward day) strictly after `today`. */
export function nextSpringForward(today: string): string {
  const lastSunday = (year: number): string => {
    let d = `${year}-03-31`;
    while (isoWeekday(d) !== 7) d = addDays(d, -1);
    return d;
  };
  const year = Number(today.slice(0, 4));
  const thisYear = lastSunday(year);
  return thisYear > today ? thisYear : lastSunday(year + 1);
}

// ---------------------------------------------------------------------------------------------------------
// Tracker: what a suite created, deleted at the end of the suite
// ---------------------------------------------------------------------------------------------------------

/** DELETE /v1/reminders/{seriesId} (a stand-alone or user-managed series). Never throws. */
export async function deleteSeriesQuietly(s: PetsSuite, seriesId: string): Promise<void> {
  try {
    const got = await getSeries(s, seriesId);
    if (got.status !== 200) return;
    await api(s.rt, 'DELETE', `/v1/reminders/${seriesId}`, {
      token: token(s),
      headers: ifMatch(got.body.series.version),
    });
  } catch (e) {
    console.error(`[T032] series cleanup failed (${seriesId}): ${(e as Error).message}`);
  }
}

/** Deletes one record: its user-managed series first, then the record (a large course answers 202: bounded retry). */
export async function deleteRecordQuietly(
  s: PetsSuite,
  petId: string,
  recordId: string,
): Promise<void> {
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const got = await getRecord(s, petId, recordId);
      if (got.status === 404) return;
      if (got.status !== 200) throw new Error(`record read answered ${got.status}`);
      for (const lr of got.body.linkedReminders) {
        if (!lr.managed && lr.state !== 'cancelled') await deleteSeriesQuietly(s, lr.seriesId);
      }
      let res = await deleteRecord(s, petId, recordId, got.body.version);
      if (res.status === 400)
        res = await deleteRecord(s, petId, recordId, got.body.version, 'cancel');
      if (res.status === 204 || res.status === 404) return;
      if (res.status === 202) {
        await sleep(1_000);
        continue;
      }
      throw new Error(`record delete answered ${res.status}`);
    }
  } catch (e) {
    console.error(`[T032] record cleanup failed (${recordId}): ${(e as Error).message}`);
  }
}

export interface Tracker {
  /** POST a record (paced) and remember it for the cleanup when it was created. */
  create(
    petId: string,
    body: Record<string, unknown>,
    key?: string,
  ): Promise<ApiResult<RecordBody & ErrBody>>;
  /** Same, and fails the setup unless the answer is 201. */
  createOk(petId: string, body: Record<string, unknown>): Promise<RecordBody>;
  /** A stand-alone 004 reminder (paced), deleted by the cleanup. */
  reminderOk(input: ReminderInput): Promise<SeriesDetailBody>;
  /** Remember a record or a series created by other means. */
  trackRecord(petId: string, recordId: string): void;
  trackSeries(seriesId: string): void;
  /** Deletes everything tracked (records last-created first, then the stand-alone reminders). Never throws. */
  cleanup(): Promise<void>;
}

export function tracker(s: PetsSuite): Tracker {
  const records: { petId: string; recordId: string }[] = [];
  const series: string[] = [];
  const t: Tracker = {
    async create(petId, body, key) {
      const res = await createRecord(s, petId, body, key);
      if ((res.status === 201 || res.status === 200) && typeof res.body.recordId === 'string')
        records.push({ petId, recordId: res.body.recordId });
      return res;
    },
    async createOk(petId, body) {
      const res = await t.create(petId, body);
      if (res.status !== 201)
        throw new Error(`Record create answered ${res.status}: ${JSON.stringify(res.body)}`);
      return res.body;
    },
    async reminderOk(input) {
      const created = await mustCreate(s, input);
      series.push(created.series.seriesId);
      return created;
    },
    trackRecord: (petId, recordId) => void records.push({ petId, recordId }),
    trackSeries: (seriesId) => void series.push(seriesId),
    async cleanup() {
      for (const r of [...records].reverse()) await deleteRecordQuietly(s, r.petId, r.recordId);
      for (const id of [...series].reverse()) await deleteSeriesQuietly(s, id);
      records.length = 0;
      series.length = 0;
    },
  };
  return t;
}
