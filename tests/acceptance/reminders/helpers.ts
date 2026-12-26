/**
 * Helpers of the 004 acceptance suites (reminders, calendar, notifications, email) [T036].
 * Reuses the 003 harness (tests/acceptance/pets/helpers.ts, which reuses 001/002) and adds:
 *  - ONE main user per run, shared by every suite file through a state file in `.tmp/` (the Cognito sign-up limit is
 *    10 per hour per IP). The user is created by the first file, reused by the others (sign-in with the stored
 *    password) and deleted by the global teardown (tests/support/global-teardown-reminders.ts). The deletion re-run
 *    uses a second, throw-away user;
 *  - paced reminder creates (>= 3 s apart, also across files), pet creation and cleanup;
 *  - the notification-sweep dev test mode (`{ mode: 'test', asOf, onlySub, slots, capture }`) through the AWS SDK
 *    Lambda client, and a synthetic SES event for `ses-events`;
 *  - bounded polls: GSI reads <= 10 s, pet purge <= 15 min, every Lambda call <= 120 s.
 * Never run in CI and never against prod. Needs the maintainer AWS credentials (AWS_PROFILE).
 *
 * Extra environment variables (all optional):
 *   ACCEPTANCE_SWEEP_FUNCTION          default `truffe-pet-health-<env>-notification-sweep`
 *   ACCEPTANCE_SES_EVENTS_FUNCTION     default `truffe-pet-health-<env>-ses-events`
 *   ACCEPTANCE_SES_CONFIGURATION_SET   default `truffe-pet-health-<env>-default` (the `ses:configuration-set` tag)
 */
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { MAIN_INDEX, gsi2, slotFloor, slotShard } from '@truffe-pet-health/shared/model/keys';
import { PreferencesSchema, type PreferencesUpdate } from '@truffe-pet-health/shared/api/account';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { addDays, localToUtc, shiftDate } from '@truffe-pet-health/shared/time/zone';

import { loadIdentityAcceptanceEnv } from '../../support/env.ts';
import {
  acknowledgePending,
  api,
  cleanupUser,
  createCodeSource,
  createConfirmedUser,
  createPet,
  deletePet,
  getPet,
  ifMatch,
  newRunId,
  pollUntil,
  resolveRuntime,
  resourceNameOf,
  sleep,
  srpSignIn,
  token,
  type ApiResult,
  type ErrBody,
  type IdentityRuntime,
  type PetsSuite,
} from '../pets/helpers.ts';

export * from '../pets/helpers.ts';

// ---------------------------------------------------------------------------------------------------------
// Constants and wire types
// ---------------------------------------------------------------------------------------------------------

/** Reminder creates are paced at >= 3 s (dev table: 8 WCU provisioned, reminder-write rate limit 300/h). */
export const REMINDER_PACE_MS = 3_000;
export const GSI_POLL_TIMEOUT_MS = 10_000;
export const LAMBDA_TIMEOUT_MS = 120_000;
export const ZONE = 'Europe/Paris';
export const SEND_TIME = '09:00';

export interface OccurrenceBody {
  occurrenceId: string;
  seriesId: string;
  petId: string;
  seq: number;
  title: string;
  category: string;
  dueDate: string;
  dueTime?: string | null;
  state: string;
  snoozed: boolean;
  snoozedUntil?: string | null;
  completedOn?: string | null;
  skipReason?: string | null;
  projected: boolean;
  version: number;
}

export interface SeriesBody {
  seriesId: string;
  petId: string;
  title: string;
  category: string;
  anchorDate: string;
  dueTime?: string | null;
  recurrence: Record<string, unknown> & { type: string };
  repeatFrom: string;
  leadDays: number[];
  channels: string[];
  state: string;
  recurring: boolean;
  version: number;
}

export interface SeriesDetailBody {
  series: SeriesBody;
  current: OccurrenceBody | null;
  history: OccurrenceBody[];
}

export interface ActionBody {
  occurrence: OccurrenceBody;
  series: SeriesBody;
  next?: OccurrenceBody | null;
  recordPrefill?: Record<string, unknown> | null;
}

export interface CalendarItemBody {
  id: string;
  kind: string;
  occurrenceId?: string;
  seriesId?: string;
  petId: string;
  petName: string;
  petColour: number;
  category: string;
  title: string;
  dueDate: string;
  dueTime?: string | null;
  state: string;
  snoozedUntil?: string | null;
  projected: boolean;
  recurring: boolean;
  version: number;
}

export interface CalendarBody {
  from: string;
  to: string;
  today: string;
  timeZone: string;
  items: CalendarItemBody[];
  pets: { petId: string; name: string; colour: number }[];
  truncated: boolean;
}

export interface NotificationBody {
  notificationId: string;
  type: string;
  titleKey: string;
  params: Record<string, string | number | boolean>;
  link?: string | null;
  read: boolean;
  createdAt: string;
}

export interface NotificationPageBody {
  items: NotificationBody[];
  nextCursor?: string | null;
  unread: number;
}

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  slot: string;
}

export interface TestSweepResult {
  mode: 'test';
  groups: number;
  rendered: RenderedMail[];
}

// ---------------------------------------------------------------------------------------------------------
// The shared main user (one per run)
// ---------------------------------------------------------------------------------------------------------

interface MainUserState {
  email: string;
  password: string;
  sub: string;
  runId: string;
  lastCreateAt: number;
}

/** `<repo>/.tmp/acceptance-004-main-user.json` (`.tmp/` is git-ignored). Holds a throw-away dev password only. */
export const STATE_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-004-main-user.json', import.meta.url),
);

export function readState(): MainUserState | undefined {
  if (!existsSync(STATE_FILE)) return undefined;
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as MainUserState;
  } catch {
    return undefined;
  }
}

function writeState(state: MainUserState): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8');
}

export function removeState(): void {
  if (existsSync(STATE_FILE)) unlinkSync(STATE_FILE);
}

/**
 * The main suite context: reuses the run's main user when the state file holds a user that can still sign in,
 * else creates one (1 Cognito email). Files run one after the other (vitest.acceptance.config.ts).
 */
export async function startMain(tag: string): Promise<PetsSuite> {
  const env = loadIdentityAcceptanceEnv();
  const rt = await resolveRuntime(env);
  const saved = readState();
  if (saved !== undefined) {
    const outcome = await srpSignIn(rt, saved.email, saved.password);
    if (outcome.kind === 'tokens') {
      return {
        rt,
        user: {
          user: { email: saved.email, password: saved.password, sub: saved.sub },
          tokens: outcome.tokens,
        },
        emailBase: env.emailBase,
        runId: saved.runId,
        petIds: [],
      };
    }
    removeState();
  }
  const runId = newRunId();
  const user = await createConfirmedUser(rt, createCodeSource(env, rt), env.emailBase, runId, tag);
  await acknowledgePending(rt, user.tokens.accessToken);
  writeState({
    email: user.user.email,
    password: user.user.password,
    sub: user.user.sub ?? '',
    runId,
    lastCreateAt: 0,
  });
  return { rt, user, emailBase: env.emailBase, runId, petIds: [] };
}

// ---------------------------------------------------------------------------------------------------------
// Isolated sweep users (one per sweeping suite file)
// ---------------------------------------------------------------------------------------------------------

interface IsolatedUserState {
  email: string;
  password: string;
  sub: string;
  runId: string;
}

/** `<repo>/.tmp/acceptance-004-isolated-users.json`: tag -> throw-away dev user, deleted by the global teardown. */
export const ISOLATED_STATE_FILE = fileURLToPath(
  new URL('../../../.tmp/acceptance-004-isolated-users.json', import.meta.url),
);

export function readIsolatedState(): Record<string, IsolatedUserState> {
  if (!existsSync(ISOLATED_STATE_FILE)) return {};
  try {
    return JSON.parse(readFileSync(ISOLATED_STATE_FILE, 'utf8')) as Record<
      string,
      IsolatedUserState
    >;
  } catch {
    return {};
  }
}

export function removeIsolatedState(): void {
  if (existsSync(ISOLATED_STATE_FILE)) unlinkSync(ISOLATED_STATE_FILE);
}

/**
 * Suite context of a sweeping file that must not share the main user: the sender writes ONE email marker per user
 * and local slot (FR-102), so a test that schedules an entry into a slot already swept for the user gets no mail.
 * One user per file TAG (3 Cognito emails for the 3 sweeping files, not one per test), stored in the pool file,
 * reused when it can still sign in (a rerun inside the same run) and deleted by the global teardown.
 * Inside the file, every sweeping test still uses its own due day / slot.
 */
export async function startIsolated(tag: string): Promise<PetsSuite> {
  const env = loadIdentityAcceptanceEnv();
  const rt = await resolveRuntime(env);
  const pool = readIsolatedState();
  const saved = pool[tag];
  if (saved !== undefined) {
    const outcome = await srpSignIn(rt, saved.email, saved.password);
    if (outcome.kind === 'tokens') {
      return {
        rt,
        user: {
          user: { email: saved.email, password: saved.password, sub: saved.sub },
          tokens: outcome.tokens,
        },
        emailBase: env.emailBase,
        runId: saved.runId,
        petIds: [],
      };
    }
  }
  const runId = newRunId();
  const user = await createConfirmedUser(rt, createCodeSource(env, rt), env.emailBase, runId, tag);
  await acknowledgePending(rt, user.tokens.accessToken);
  mkdirSync(dirname(ISOLATED_STATE_FILE), { recursive: true });
  writeFileSync(
    ISOLATED_STATE_FILE,
    JSON.stringify({
      ...readIsolatedState(),
      [tag]: {
        email: user.user.email,
        password: user.user.password,
        sub: user.user.sub ?? '',
        runId,
      },
    }),
    'utf8',
  );
  return { rt, user, emailBase: env.emailBase, runId, petIds: [] };
}

/** Second, throw-away user (the deletion re-run): 1 more Cognito email. */
export async function startSecond(tag: string): Promise<PetsSuite> {
  const env = loadIdentityAcceptanceEnv();
  const rt = await resolveRuntime(env);
  const runId = newRunId();
  const user = await createConfirmedUser(rt, createCodeSource(env, rt), env.emailBase, runId, tag);
  await acknowledgePending(rt, user.tokens.accessToken);
  return { rt, user, emailBase: env.emailBase, runId, petIds: [] };
}

export const subOf = (s: PetsSuite): string => s.user.user.sub ?? '';

/** Deletes the pets created by this file (their reminders go with them, FR-099). Keeps the shared user. */
export async function cleanupMain(s: PetsSuite | undefined): Promise<void> {
  if (s === undefined) return;
  for (const petId of s.petIds) {
    try {
      const got = await getPet(s, petId);
      if (got.status === 200) await deletePet(s, petId, got.body.pet.name);
    } catch (e) {
      console.error(`[T036] pet cleanup failed (${petId}): ${(e as Error).message}`);
    }
  }
}

/** Deletes the second user (pets first are not needed: the account purge removes everything). */
export async function cleanupSecond(s: PetsSuite | undefined): Promise<void> {
  if (s === undefined) return;
  await cleanupUser(s.rt, { ...s.user.user }).catch((e: unknown) =>
    console.error(`[T036] second user cleanup failed: ${(e as Error).message}`),
  );
}

// ---------------------------------------------------------------------------------------------------------
// Preferences, pets, dates
// ---------------------------------------------------------------------------------------------------------

export type NotifyPatch = Partial<PreferencesUpdate['notify']>;

/** Sets the time zone and any `notify` fields (defaults of the suites: Paris, 09:00, emails and follow-ups on). */
export async function setNotify(
  s: PetsSuite,
  patch: NotifyPatch & { timeZone?: string } = {},
): Promise<void> {
  const { timeZone, ...notifyPatch } = patch;
  const got = await api(s.rt, 'GET', '/v1/me/preferences', { token: token(s) });
  const current = PreferencesSchema.parse(got.body);
  const { version, pendingEmailChange: _pending, ...rest } = current;
  const update: PreferencesUpdate = {
    ...rest,
    timeZone: timeZone ?? rest.timeZone,
    notify: {
      ...rest.notify,
      emailReminders: true,
      sendTime: SEND_TIME,
      weeklyDigest: false,
      overdueFollowUps: true,
      defaultLeadDays: [7, 0],
      ...notifyPatch,
    },
  };
  const put = await api(s.rt, 'PUT', '/v1/me/preferences', {
    token: token(s),
    body: update,
    headers: ifMatch(version),
  });
  if (put.status !== 200) throw new Error(`Preferences update answered ${put.status}`);
}

/** Resets the shared user to the suite defaults (Paris, 09:00, emails on, follow-ups on, digest off). */
export const resetNotify = (s: PetsSuite): Promise<void> => setNotify(s, { timeZone: ZONE });

/** Creates an active pet (2 s paced by the 003 helper contract) and returns its id. */
export async function newPet(
  s: PetsSuite,
  name: string,
  species: 'dog' | 'cat' = 'dog',
): Promise<string> {
  const res = await createPet(s, { name, species });
  if (res.status !== 201) throw new Error(`Pet creation answered ${res.status}`);
  await sleep(2_000);
  return res.body.pet.petId;
}

/** Today in the owner's zone. */
export const todayOf = (zone = ZONE): string => todayInZone(zone, new Date());
export { addDays, shiftDate };

// ---------------------------------------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------------------------------------

let keyCounter = 0;
/** Idempotency-Key matching ^[A-Za-z0-9_-]{16,64}$ (the 004 minimum is 16). */
export const remKey = (s: PetsSuite, label = 'r'): string =>
  `acc4-${s.runId}-${label}-${Date.now().toString(36)}-${(keyCounter += 1)}`;

/** Waits until >= 3 s have passed since the previous reminder create of ANY file of this run. */
export async function pace(): Promise<void> {
  const state = readState();
  const last = Math.max(state?.lastCreateAt ?? 0, lastCreateInProcess);
  const wait = last + REMINDER_PACE_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCreateInProcess = Date.now();
  if (state !== undefined) writeState({ ...state, lastCreateAt: lastCreateInProcess });
}
let lastCreateInProcess = 0;

export interface ReminderInput {
  petId: string;
  title?: string | undefined;
  category?: string;
  dueDate: string;
  dueTime?: string;
  recurrence?: Record<string, unknown>;
  repeatFrom?: 'completion' | 'due';
  leadDays?: number[];
  channels?: string[];
  notes?: string;
}

/** POST /v1/reminders, paced. `title: undefined` is omitted (missing-title scenario). */
export async function createReminder(
  s: PetsSuite,
  input: ReminderInput,
  key = remKey(s),
): Promise<ApiResult<SeriesDetailBody & ErrBody>> {
  await pace();
  const { title, ...rest } = input;
  const body = {
    category: 'other',
    recurrence: { type: 'none' },
    leadDays: [],
    ...rest,
    ...('title' in input ? (title === undefined ? {} : { title }) : { title: 'Reminder' }),
  };
  return api(s.rt, 'POST', '/v1/reminders', {
    token: token(s),
    body,
    headers: { 'idempotency-key': key },
  });
}

/** Creates a reminder and fails the test setup unless it answers 201. */
export async function mustCreate(s: PetsSuite, input: ReminderInput): Promise<SeriesDetailBody> {
  const res = await createReminder(s, input);
  if (res.status !== 201)
    throw new Error(`Reminder create answered ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

export const getSeries = (s: PetsSuite, seriesId: string): Promise<ApiResult<SeriesDetailBody>> =>
  api(s.rt, 'GET', `/v1/reminders/${seriesId}`, { token: token(s) });

export const getOccurrence = (
  s: PetsSuite,
  occurrenceId: string,
): Promise<
  ApiResult<{ occurrence: OccurrenceBody; series: SeriesBody; current: boolean; actions: string[] }>
> => api(s.rt, 'GET', `/v1/occurrences/${occurrenceId}`, { token: token(s) });

/** If-Match of an occurrence: its own version, or the series version while it is projected (CL-09). */
export const versionOf = (occ: OccurrenceBody, series: SeriesBody): number =>
  occ.projected || occ.version === 0 ? series.version : occ.version;

/** POST/PATCH/DELETE on an occurrence with the right If-Match (fetches the current one first). */
export async function occurrenceAction<T = ActionBody & ErrBody>(
  s: PetsSuite,
  occurrenceId: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  suffix: '' | '/snooze' | '/skip' | '/reschedule',
  body?: unknown,
): Promise<ApiResult<T>> {
  const got = await getOccurrence(s, occurrenceId);
  if (got.status !== 200) throw new Error(`Occurrence read answered ${got.status}`);
  return api<T>(s.rt, method, `/v1/occurrences/${occurrenceId}${suffix}`, {
    token: token(s),
    ...(body !== undefined && { body }),
    headers: ifMatch(versionOf(got.body.occurrence, got.body.series)),
  });
}

export function markDone(
  s: PetsSuite,
  occurrenceId: string,
  completedOn?: string,
  key = remKey(s, 'd'),
): Promise<ApiResult<ActionBody & ErrBody>> {
  return api(s.rt, 'POST', `/v1/occurrences/${occurrenceId}/done`, {
    token: token(s),
    ...(completedOn !== undefined && { body: { completedOn } }),
    headers: { 'idempotency-key': key },
  });
}

export async function getCalendar(
  s: PetsSuite,
  from: string,
  to: string,
  extra: { petIds?: string[]; categories?: string[] } = {},
): Promise<ApiResult<CalendarBody & ErrBody>> {
  const q = new URLSearchParams({ from, to });
  if (extra.petIds !== undefined) q.set('petIds', extra.petIds.join(','));
  if (extra.categories !== undefined) q.set('categories', extra.categories.join(','));
  return api(s.rt, 'GET', `/v1/calendar?${q.toString()}`, { token: token(s) });
}

/** Items of one series in a calendar window (the window must be <= 92 days). */
export async function seriesDates(
  s: PetsSuite,
  seriesId: string,
  from: string,
  to: string,
): Promise<string[]> {
  const res = await getCalendar(s, from, to);
  if (res.status !== 200) throw new Error(`Calendar answered ${res.status}`);
  return res.body.items
    .filter((i) => i.seriesId === seriesId)
    .map((i) => i.dueDate)
    .sort();
}

export const listNotifications = (
  s: PetsSuite,
  limit = 50,
): Promise<ApiResult<NotificationPageBody>> =>
  api(s.rt, 'GET', `/v1/notifications?limit=${limit}`, { token: token(s) });

export async function unreadCount(s: PetsSuite): Promise<number> {
  const res = await api<{ unread: number }>(s.rt, 'GET', '/v1/notifications/unread-count', {
    token: token(s),
  });
  return res.body.unread;
}

export async function emailDeliveryIssue(s: PetsSuite): Promise<boolean> {
  const res = await api<{ emailDeliveryIssue: boolean }>(s.rt, 'GET', '/v1/me/session', {
    token: token(s),
  });
  return res.body.emailDeliveryIssue;
}

// ---------------------------------------------------------------------------------------------------------
// Notification entries and the sweep dev test mode
// ---------------------------------------------------------------------------------------------------------

export interface EntryItem {
  SK: string;
  kind?: string;
  slot?: string;
  status?: string;
  localDate?: string;
  localTime?: string;
  sendAtUtc?: string;
  channels?: unknown;
  outcomes?: Record<string, string>;
  occurrenceId?: string;
  GSI2PK?: string;
}

/** Pending or settled notification entries of a user (`NE#...` under the user partition, consistent read). */
export async function entriesOf(rt: IdentityRuntime, sub: string): Promise<EntryItem[]> {
  const out: EntryItem[] = [];
  let key: Record<string, unknown> | undefined;
  do {
    const res = await rt.ddb.send(
      new QueryCommand({
        TableName: rt.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :ne)',
        ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':ne': 'NE#' },
        ConsistentRead: true,
        ...(key !== undefined && { ExclusiveStartKey: key }),
      }),
    );
    out.push(...((res.Items ?? []) as EntryItem[]));
    key = res.LastEvaluatedKey;
  } while (key !== undefined);
  return out;
}

/** Entries of one occurrence (`NE#<petId>#<seriesId>#<seq6>#<lead>`), pending only unless `all`. */
export async function entriesOfOccurrence(
  rt: IdentityRuntime,
  sub: string,
  occurrenceId: string,
  all = false,
): Promise<EntryItem[]> {
  const [petId, seriesId, seq] = occurrenceId.split('.');
  const prefix = `NE#${petId}#${seriesId}#${seq}#`;
  return (await entriesOf(rt, sub)).filter(
    (e) => e.SK.startsWith(prefix) && (all || e.status === 'pending'),
  );
}

/** Lead segment of an entry sort key (`L007`, `F001`, `S001`). */
export const leadOfEntry = (e: EntryItem): string => e.SK.slice(e.SK.lastIndexOf('#') + 1);

/** UTC slot (`YYYY-MM-DDTHH:MM`) of a local date and time in a zone. */
export const slotOf = (localDate: string, localTime: string, zone = ZONE): string =>
  slotFloor(localToUtc(localDate, localTime, zone));

/** Instant of a slot, for `asOf`. */
export const asOfSlot = (slot: string, plusMs = 0): string =>
  new Date(new Date(`${slot}:00.000Z`).getTime() + plusMs).toISOString();

/**
 * GSI2 read (eventually consistent) of the slot partition of the user, polled for at most 10 s until every given
 * entry sort key is listed. Returns the sort keys found.
 */
export async function waitForGsiEntries(
  rt: IdentityRuntime,
  sub: string,
  slot: string,
  minimum = 1,
): Promise<string[]> {
  return pollUntil(
    `GSI2 lists ${minimum} entry(ies) of the user in slot ${slot}`,
    async () => {
      const res = await rt.ddb.send(
        new QueryCommand({
          TableName: rt.tableName,
          IndexName: MAIN_INDEX.GSI2,
          KeyConditionExpression: 'GSI2PK = :p AND begins_with(GSI2SK, :u)',
          ExpressionAttributeValues: {
            ':p': gsi2.slotPartition(slot, slotShard(sub)),
            ':u': `${sub}#`,
          },
        }),
      );
      const found = (res.Items ?? []).map((i) => String(i.GSI2SK));
      return found.length >= minimum ? found : undefined;
    },
    GSI_POLL_TIMEOUT_MS,
    1_000,
  );
}

let lambdaClient: LambdaClient | undefined;
async function invokeJson(
  rt: IdentityRuntime,
  functionName: string,
  payload: unknown,
): Promise<unknown> {
  lambdaClient ??= new LambdaClient({ region: rt.region });
  const res = await lambdaClient.send(
    new InvokeCommand({
      FunctionName: functionName,
      Payload: Buffer.from(JSON.stringify(payload)),
    }),
    { abortSignal: AbortSignal.timeout(LAMBDA_TIMEOUT_MS) },
  );
  const text = res.Payload === undefined ? '' : Buffer.from(res.Payload).toString('utf8');
  if (res.FunctionError !== undefined)
    throw new Error(`${functionName} failed: ${text.slice(0, 300)}`);
  return text === '' ? undefined : JSON.parse(text);
}

/** Trimmed environment variable, or the fallback when it is unset or blank. */
const envOr = (name: string, fallback: string): string => {
  const v = process.env[name]?.trim();
  return v === undefined || v === '' ? fallback : v;
};

export const sweepFunctionName = (rt: IdentityRuntime): string =>
  envOr('ACCEPTANCE_SWEEP_FUNCTION', resourceNameOf(rt, 'notification-sweep'));
export const sesEventsFunctionName = (rt: IdentityRuntime): string =>
  envOr('ACCEPTANCE_SES_EVENTS_FUNCTION', resourceNameOf(rt, 'ses-events'));
export const sesConfigurationSet = (rt: IdentityRuntime): string =>
  envOr('ACCEPTANCE_SES_CONFIGURATION_SET', resourceNameOf(rt, 'default'));

/**
 * Sweep test mode (CL-28, dev only): processes the given UTC slots for ONE user as if it were `asOf`, never moves the
 * watermark, returns the rendered emails instead of calling SES. Waits (<= 10 s) for the GSI2 to list the user first.
 */
export async function sweepTest(
  s: PetsSuite,
  slots: string[],
  asOf: string,
  options: { capture?: boolean; waitGsi?: boolean } = {},
): Promise<TestSweepResult> {
  const sub = subOf(s);
  if (options.waitGsi !== false) {
    for (const slot of slots) await waitForGsiEntries(s.rt, sub, slot);
  }
  const out = (await invokeJson(s.rt, sweepFunctionName(s.rt), {
    mode: 'test',
    asOf,
    onlySub: sub,
    slots,
    capture: options.capture ?? true,
  })) as TestSweepResult;
  return out;
}

/** Notifications of the user created by the sweep, polled for <= 10 s until `predicate` holds. */
export async function waitForNotifications(
  s: PetsSuite,
  predicate: (items: NotificationBody[]) => boolean,
  what: string,
): Promise<NotificationBody[]> {
  return pollUntil(
    what,
    async () => {
      const res = await listNotifications(s);
      return res.status === 200 && predicate(res.body.items) ? res.body.items : undefined;
    },
    GSI_POLL_TIMEOUT_MS,
    1_000,
  );
}

/** Synthetic SES event (bounce or complaint) for `ses-events`; the Lambda reads the configuration-set tag. */
export async function sendSesEvent(
  rt: IdentityRuntime,
  kind: 'permanent-bounce' | 'transient-bounce' | 'complaint',
  address: string,
  configurationSet = sesConfigurationSet(rt),
): Promise<{ suppressed?: number; ignored: number; reason?: string }> {
  const mail = { tags: { 'ses:configuration-set': [configurationSet] } };
  const event =
    kind === 'complaint'
      ? {
          'detail-type': 'Email Complaint Received',
          detail: { mail, complaint: { complainedRecipients: [{ emailAddress: address }] } },
        }
      : {
          'detail-type': 'Email Bounced',
          detail: {
            mail,
            bounce: {
              bounceType: kind === 'permanent-bounce' ? 'Permanent' : 'Transient',
              bouncedRecipients: [{ emailAddress: address }],
            },
          },
        };
  return (await invokeJson(rt, sesEventsFunctionName(rt), event)) as {
    suppressed?: number;
    ignored: number;
    reason?: string;
  };
}

/** Polls GET /v1/me/session (<= 10 s, GSI-backed profile write) until `emailDeliveryIssue` equals `expected`. */
export async function waitForDeliveryIssue(s: PetsSuite, expected: boolean): Promise<void> {
  await pollUntil(
    `emailDeliveryIssue = ${String(expected)}`,
    async () => ((await emailDeliveryIssue(s)) === expected ? true : undefined),
    GSI_POLL_TIMEOUT_MS,
    1_000,
  );
}

/** Captured emails that mention a title (other pending entries of the shared user may share the slot). */
export const mailsAbout = (mails: RenderedMail[], title: string): RenderedMail[] =>
  mails.filter((m) => m.text.includes(title) || m.html.includes(title));

/** Sweep `probe` mode: `{ lastSlot, lagSeconds }`, no side effect. */
export async function sweepProbe(
  rt: IdentityRuntime,
): Promise<{ mode: 'probe'; lastSlot: string | null; lagSeconds: number }> {
  return (await invokeJson(rt, sweepFunctionName(rt), { mode: 'probe' })) as {
    mode: 'probe';
    lastSlot: string | null;
    lagSeconds: number;
  };
}

/** Test-data reset only: puts the shared user's PROFILE back to `delivering` (the 002 support action does the same). */
export async function clearSuppression(s: PetsSuite): Promise<void> {
  await s.rt.ddb.send(
    new UpdateCommand({
      TableName: s.rt.tableName,
      Key: { PK: `USER#${subOf(s)}`, SK: 'PROFILE' },
      UpdateExpression:
        'SET emailDeliveryStatus = :d REMOVE emailSuppressedAt, emailSuppressedReason',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeValues: { ':d': 'delivering' },
    }),
  );
}

/** Unsubscribe token of a captured email: the `List-Unsubscribe` header when present, else the page link fragment. */
export function unsubscribeToken(mail: RenderedMail): string | undefined {
  const header = mail.headers['List-Unsubscribe'];
  const fromHeader = header === undefined ? undefined : /[?&]t=([^>&\s]+)/.exec(header)?.[1];
  const fromPage = /\/email\/unsubscribe#t=([^"'\s<>]+)/.exec(mail.html + ' ' + mail.text)?.[1];
  const raw = fromHeader ?? fromPage;
  return raw === undefined ? undefined : decodeURIComponent(raw);
}

/** Item dates (`YYYY-MM-DD`) are shifted without a clock: `plus(today, 3)`. */
export const plus = (date: string, days: number): string => addDays(date, days);

export {
  PreferencesSchema,
  sleep,
  pollUntil,
  api,
  token,
  ifMatch,
  type PetsSuite,
  type ErrBody,
  type ApiResult,
};
