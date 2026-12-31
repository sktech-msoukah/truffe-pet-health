// Sender of one user group (CL-18, data-model 2.4 and 5.5, T002 F-05 to F-09) [FR-098] [FR-101] [FR-102] [FR-104]
// [FR-107] [NFR-006] [FR-024] [US-011]. Called in-process by the sweep for the entries of ONE user read in a slot.
//
//   1. profile (SC); a user that is not `active` -> every entry `skipped: USER_NOT_ACTIVE`, nothing written;
//   2. entries (SC), dropped when expired or no longer pending; (T038, CR-05) an entry whose queue slot
//      `retrySlot ?? slot` is after the current slot is left alone, with no write (a stale GSI2 read: it is delivered in
//      its own partition); a lazy re-plan for a stale `computedWith` (5.3, F-02);
//   3. per-entry checks (CL-18): occurrence pending and current, not snoozed, local date still matching, series
//      active, pet active and owned, follow-ups switch, digest switch;
//   4. in-app: ONE grouped transaction per slot sub-group (`writeNotifications`, F-09), deterministic ids;
//   5. email: one grouped email per user and PLANNED slot (FR-102), the marker protocol of 2.4 (F-06). The account is
//      read and the email rendered BEFORE the marker is written (a Cognito, SSM or render error leaves no marker):
//        PutItem `sending` (attribute_not_exists) -> SES -> `sent` | `skipped` | `failed` (SES answered an error);
//        a timeout or unknown outcome leaves `sending` and is never resent (10.2 B, `settleUnknown`): the entries are
//        moved aside to the slot after the marker is 15 minutes old, and there, still `sending`, they are finalised
//        `skipped: SES_UNKNOWN` (StuckSending alarm). Nothing holds the sweep's slot;
//        `failed` re-queues the entries through GSI2PK only (F-05), at most 3 attempts within 24 h;
//        a `sent` or `skipped` marker that does not list an entry (lazy catch-up, test mode, race) never loses that
//        entry (10.3 rule 2): an email-level skip reason, `TOO_LATE` after 24 h, else it is deferred to the next slot;
//   6. every entry gets its terminal status (REMOVE GSI2*) in a write conditioned on
//      `#status = :pending AND #slot = :slot` (F-08); the digest puts the next Monday's entry.
//
// `parkFailedGroup` (10.2 A) is the sweep's way to move a group that THREW aside (`groupFailures`, retry 10 minutes
// later, `SENDER_ERROR` after 3 or after 24 h): the sender owns every entry write.
//
// Dose chain (005 CL-09, A8): when the entry of dose k is processed, the sender calls the registered hook
// (`registerDoseChain()`, `advanceDoseChain` of the dose engine) so that `currentSeq` moves to the next dose. The hook
// runs after a successful `finalise` (sent or skipped, whatever the reason except `NOT_PENDING`, `PET_NOT_ACTIVE`,
// `USER_NOT_ACTIVE`, which are never registered), and as soon as the in-app outcome is stored when the email is
// re-queued, moved aside or deferred (dose emails are not retried: accepted, SES is off). A failing hook is logged
// (`DoseChainAdvanced`, outcome `error`) and never fails the batch; `reseedDoseChain` heals a stale chain.
//
// Degraded paths: NO_SENDER and NOT_ALLOW_LISTED mark the marker and the entries `skipped` (no retry); the in-app
// notifications are kept. The address comes from Cognito `AdminGetUser` at send time (OQ-9, D14): never stored,
// never logged. Logs carry counts and ids only.
//
// Environment of the Lambda (set by the CDK, T029): MAIN_TABLE_NAME, USER_POOL_ID, APP_ENV, WEB_BASE_URL,
// API_BASE_URL, SES_SEND_RATE (emails/s, dev 1, prod 10), SWEEP_GROUPS_PER_SECOND (groups/s, dev 1, prod 20),
// MESSAGING_FROM_EMAIL_PARAM, MESSAGING_CONFIGURATION_SET_PARAM, EMAIL_ALLOW_LIST (dev), and the HMAC key
// parameter of `platform/secrets.ts` (api/email-hmac-key).
import { MetricUnit } from '@aws-lambda-powertools/metrics';
import { AdminGetUserCommand } from '@aws-sdk/client-cognito-identity-provider';
import { BatchGetCommand, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  TTL_SECONDS,
  decodeOccurrenceRef,
  gsi2,
  keys,
  nextSlotAfter,
  parseLeadSeg,
  slotFloor,
  slotToDate,
  ttlFrom,
} from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { computeSend, occurrenceState, shiftDate } from '@truffe-pet-health/shared/time/index';
import { cognitoClient } from '../identity/cognito.ts';
import { getDetailedMailer, type DetailedMailer } from '../identity/mail/mailer.ts';
import { conditionFailedItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import { logger, metrics } from '../platform/logger.ts';
import {
  advanceDoseChain,
  type AdvanceDoseChainInput,
  type AdvanceDoseChainResult,
} from '../reminders/doses.ts';
import { computeDigest, isDigestEmpty, scheduleNextDigest } from './digest.ts';
import { DEFAULT_SEND_TIME, DOSE_SERIES_PROJECTION, doseSendOf } from './materialise.ts';
import {
  renderReminderEmail,
  type TripChangeEmailItem,
  type DigestSection,
  type ReminderEmailItem,
  type ReminderEmailState,
} from './templates.ts';
import { signUnsubscribeToken } from './unsubscribe-token.ts';
import { writeNotifications, type NotificationInput } from './write.ts';

/** Email attempts (CL-18) and the age after which a `sending` marker raises the alarm (2.4). */
export const MAX_EMAIL_ATTEMPTS = 3;
export const STUCK_SENDING_MS = 15 * 60_000;
/** (T038, 10.2 A) A group that throws is moved aside at most this many times, then its entries are `SENDER_ERROR`. */
export const MAX_GROUP_FAILURES = 3;
export const GROUP_RETRY_DELAY_MS = 600_000;
const CATCH_UP_MS = 24 * 3_600_000;
const SLOT_MS = 5 * 60_000;
const BATCH_GET_MAX = 100;

// ---------------------------------------------------------------------------
// Dose chain hook (registered explicitly: `sideEffects: false` bundles drop bare imports, check-bundles asserts it)
// ---------------------------------------------------------------------------

export type DoseChainHook = (input: AdvanceDoseChainInput) => Promise<AdvanceDoseChainResult>;

/** Marker string of the registration (asserted in the notification-sweep bundle by `check-bundles`). */
export const DOSE_CHAIN_MARKER = 'notifications.dose-chain-hook';

let doseChainHook: DoseChainHook | undefined;

/** Registers the dose-chain hook (`advanceDoseChain` by default). Call at module load of the sweep handler. */
export function registerDoseChain(hook: DoseChainHook = advanceDoseChain): string {
  doseChainHook = hook;
  return DOSE_CHAIN_MARKER;
}

/** Tests: removes the hook. */
export function resetDoseChain(): void {
  doseChainHook = undefined;
}

// ---------------------------------------------------------------------------
// Dependencies and pacing
// ---------------------------------------------------------------------------

export interface AccountEmail {
  email: string;
  verified: boolean;
}

export interface SenderConfig {
  webBase: string;
  apiBase: string;
  env: string;
}

export interface SenderDeps {
  mailer: Pick<DetailedMailer, 'deliver'>;
  /** `AdminGetUser`; undefined when the Cognito user does not exist. Called once per group, only when needed. */
  getEmail: (sub: string) => Promise<AccountEmail | undefined>;
  now: () => Date;
  config: SenderConfig;
  /** Awaited before each user group (SWEEP_GROUPS_PER_SECOND, F-09). */
  groupPace: () => Promise<void>;
  /** Awaited before each SES call (SES_SEND_RATE). */
  sendPace: () => Promise<void>;
  /** Test mode (CL-28): render and record, never call SES. */
  capture?: boolean;
}

/** A pacer that lets at most `ratePerSecond` callers through per second (no burst). `now` and `sleep` are injectable. */
export function createPacer(
  ratePerSecond: number,
  clock: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): () => Promise<void> {
  const now = clock.now ?? Date.now;
  const sleep = clock.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const interval = ratePerSecond > 0 ? 1000 / ratePerSecond : 0;
  let nextAt = 0;
  return async () => {
    if (interval === 0) return;
    const at = Math.max(now(), nextAt);
    nextAt = at + interval;
    const wait = at - now();
    if (wait > 0) await sleep(wait);
  };
}

const numberEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const defaultGetEmail = async (sub: string): Promise<AccountEmail | undefined> => {
  const poolId = process.env.USER_POOL_ID;
  if (!poolId) throw new Error('Missing environment variable USER_POOL_ID');
  try {
    const out = await cognitoClient.send(
      new AdminGetUserCommand({ UserPoolId: poolId, Username: sub }),
    );
    const attr = (name: string): string | undefined =>
      out.UserAttributes?.find((a) => a.Name === name)?.Value;
    const email = attr('email');
    return email === undefined ? undefined : { email, verified: attr('email_verified') === 'true' };
  } catch (error) {
    if (error instanceof Error && error.name === 'UserNotFoundException') return undefined;
    throw error;
  }
};

/** Production dependencies from the environment. `overrides` is for tests and for the sweep test mode. */
export function createSenderDeps(overrides: Partial<SenderDeps> = {}): SenderDeps {
  return {
    mailer: getDetailedMailer(),
    getEmail: defaultGetEmail,
    now: () => new Date(),
    config: {
      webBase: process.env.WEB_BASE_URL ?? '',
      apiBase: process.env.API_BASE_URL ?? '',
      env: process.env.APP_ENV ?? 'local',
    },
    groupPace: createPacer(numberEnv('SWEEP_GROUPS_PER_SECOND', 1)),
    sendPace: createPacer(numberEnv('SES_SEND_RATE', 1)),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Item = Record<string, unknown>;

export interface RenderedCapture {
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
  slot: string;
}

export interface GroupResult {
  /** Always `done`: a group never holds the slot (10.2). An unknown email outcome is moved aside (`parked`). */
  status: 'done';
  /** A `sending` marker older than 15 minutes (StuckSending): never resent, the run ends with an error. */
  stuck: boolean;
  entries: number;
  inapp: number;
  emailsSent: number;
  skipped: number;
  requeued: number;
  /** Entries left alone because they were re-planned meanwhile (F-08). */
  replanned: number;
  /** Entries moved aside to a later slot because their email outcome is unknown (10.2 B). */
  parked: number;
  /** Entries not delivered now: queued in a future slot (10.3 rule 1) or moved to the next slot (rule 2). */
  deferred: number;
  rendered: RenderedCapture[];
}

const emptyResult = (): GroupResult => ({
  status: 'done',
  stuck: false,
  entries: 0,
  inapp: 0,
  emailsSent: 0,
  skipped: 0,
  requeued: 0,
  replanned: 0,
  parked: 0,
  deferred: 0,
  rendered: [],
});

interface Entry {
  sk: string;
  kind: string;
  /** Stored planned slot: the guard of every write (F-08). */
  slot: string;
  /** Queue slot while the entry is moved aside or retried (the slot of `GSI2PK`), else undefined. */
  retrySlot: string | undefined;
  /** Slot used for the marker and the in-app dedupe key (differs from `slot` only after a lazy catch-up, 5.3). */
  eff: string;
  channels: Set<string>;
  localDate: string;
  localTime: string | undefined;
  occurrenceId: string | undefined;
  petId: string | undefined;
  attempts: number;
  outcomes: Record<string, string>;
  computedWith: { timeZone?: string; sendTime?: string } | undefined;
  /** 010 `trip_change` entries: the trip and the notification params (codes only, CL-16). */
  tripId: string | undefined;
  params: Record<string, unknown> | undefined;
}

interface Deliverable {
  entry: Entry;
  /** Reminder data (absent for the digest). */
  data?: {
    petName: string;
    title: string;
    dueDate: string;
    dueTime?: string;
    snoozedUntil: string | null;
    /** Dose of a medication course: the dosage text is shown verbatim (DISC-5). */
    dosageText?: string;
    /** 010 (D11): `TRIP.latest.overall` of a `trip` series, read at send time; absent when the trip is gone. */
    readiness?: string;
  };
  /** 010 `trip_change` entry (CL-16): email only, never in-app. */
  trip?: TripChangeEmailItem;
}

const isName = (error: unknown, name: string): boolean =>
  typeof error === 'object' && error !== null && 'name' in error && error.name === name;
const isConditionFailed = (e: unknown): boolean => isName(e, 'ConditionalCheckFailedException');

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

const toEntry = (item: Item): Entry => {
  const slot = String(item.slot);
  return {
    sk: String(item.SK),
    kind: String(item.kind),
    slot,
    retrySlot: str(item.retrySlot),
    eff: slot,
    channels: item.channels instanceof Set ? (item.channels as Set<string>) : new Set<string>(),
    localDate: String(item.localDate),
    localTime: str(item.localTime),
    occurrenceId: str(item.occurrenceId),
    petId: str(item.petId),
    attempts: typeof item.attempts === 'number' ? item.attempts : 0,
    outcomes: (item.outcomes as Record<string, string> | undefined) ?? {},
    computedWith: item.computedWith as Entry['computedWith'],
    tripId: str(item.tripId),
    params:
      typeof item.params === 'object' && item.params !== null
        ? (item.params as Record<string, unknown>)
        : undefined,
  };
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function batchGet(
  keyList: readonly { PK: string; SK: string }[],
  projection: string,
  names: Record<string, string>,
): Promise<Map<string, Item>> {
  const table = mainTableName();
  const out = new Map<string, Item>();
  const unique = [...new Map(keyList.map((k) => [`${k.PK}|${k.SK}`, k])).values()];
  for (let i = 0; i < unique.length; i += BATCH_GET_MAX) {
    let pending: { PK: string; SK: string }[] = unique.slice(i, i + BATCH_GET_MAX);
    for (let attempt = 0; pending.length > 0 && attempt < 5; attempt += 1) {
      const res = await getDocClient().send(
        new BatchGetCommand({
          RequestItems: {
            [table]: {
              Keys: pending,
              ConsistentRead: true,
              ProjectionExpression: projection,
              ExpressionAttributeNames: names,
            },
          },
        }),
      );
      for (const item of (res.Responses?.[table] ?? []) as Item[]) {
        out.set(`${String(item.PK)}|${String(item.SK)}`, item);
      }
      pending = (res.UnprocessedKeys?.[table]?.Keys ?? []) as { PK: string; SK: string }[];
    }
    if (pending.length > 0) throw new Error('BatchGetItem: unprocessed keys after 5 attempts');
  }
  return out;
}

interface Profile {
  status: string;
  timeZone: string;
  sendTime: string;
  language: string;
  emailReminders: boolean;
  weeklyDigest: boolean;
  overdueFollowUps: boolean;
  suppressed: boolean;
}

async function readProfile(sub: string): Promise<Profile | undefined> {
  const res = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ConsistentRead: true,
      ProjectionExpression: '#status, #tz, #lang, #notify, #eds',
      ExpressionAttributeNames: {
        '#status': 'status',
        '#tz': 'timeZone',
        '#lang': 'language',
        '#notify': 'notify',
        '#eds': 'emailDeliveryStatus',
      },
    }),
  );
  const item = res.Item;
  if (item === undefined) return undefined;
  const notify = (item.notify ?? {}) as Record<string, unknown>;
  const sendTime = notify.sendTime;
  return {
    status: String(item.status),
    timeZone: str(item.timeZone) ?? DEFAULT_TIME_ZONE,
    sendTime: typeof sendTime === 'string' && sendTime !== '' ? sendTime : DEFAULT_SEND_TIME,
    language: str(item.language) ?? 'fr',
    emailReminders: notify.emailReminders !== false,
    weeklyDigest: notify.weeklyDigest === true,
    overdueFollowUps: notify.overdueFollowUps !== false,
    suppressed: item.emailDeliveryStatus === 'suppressed',
  };
}

// ---------------------------------------------------------------------------
// Entry writes (all guarded, F-08)
// ---------------------------------------------------------------------------

interface Ctx {
  sub: string;
  deps: SenderDeps;
  now: Date;
  profile: Profile;
  result: GroupResult;
  account?: AccountEmail | undefined;
  accountRead: boolean;
  /** Dose entries (by sort key) whose chain may advance once they are processed; never `NOT_PENDING` ones. */
  doses: Map<string, DoseRef>;
  /** Entries whose chain step already ran in this group. */
  chained: Set<string>;
}

interface DoseRef {
  petId: string;
  seriesId: string;
  seq: number;
}

/** Runs the dose-chain step of a processed dose entry (A8). Never throws: the batch must not fail on it. */
async function advanceChain(ctx: Ctx, e: Entry): Promise<void> {
  const ref = ctx.doses.get(e.sk);
  if (ref === undefined || doseChainHook === undefined || ctx.chained.has(e.sk)) return;
  ctx.chained.add(e.sk);
  try {
    await doseChainHook({ sub: ctx.sub, ...ref, now: ctx.now });
  } catch (error) {
    logger.error('dose chain step failed', {
      event: 'DoseChainAdvanced',
      outcome: 'error',
      petId: ref.petId,
      seriesId: ref.seriesId,
      seq: ref.seq,
      errorName: error instanceof Error ? error.name : 'unknown',
    });
  }
}

const GUARD = '#status = :pending AND #slot = :slot';

/** Terminal status of an entry. Returns false when the guard failed (the entry was re-planned meanwhile). */
async function finalise(
  ctx: Ctx,
  e: Entry,
  outcomes: Record<string, string>,
  reason?: string,
): Promise<boolean> {
  const sent = Object.values(outcomes).includes('sent');
  const skippedReason =
    reason ??
    Object.values(outcomes)
      .find((o) => o.startsWith('skipped:'))
      ?.slice('skipped:'.length);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.userProfile(ctx.sub).PK, SK: e.sk },
        UpdateExpression: `SET #status = :st, #outcomes = :o, sentAt = :now, expiresAt = :ttl${
          sent || skippedReason === undefined ? '' : ', #reason = :r'
        } REMOVE GSI2PK, GSI2SK, retrySlot`,
        ConditionExpression: GUARD,
        ExpressionAttributeNames: {
          '#status': 'status',
          '#slot': 'slot',
          '#outcomes': 'outcomes',
          ...(sent || skippedReason === undefined ? {} : { '#reason': 'reason' }),
        },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':slot': e.slot,
          ':st': sent ? 'sent' : 'skipped',
          ':o': outcomes,
          ':now': ctx.now.toISOString(),
          ':ttl': ttlFrom(ctx.now, TTL_SECONDS.sentEntry),
          ...(sent || skippedReason === undefined ? {} : { ':r': skippedReason }),
        },
      }),
    );
    if (sent) ctx.result.entries += 1;
    else ctx.result.skipped += 1;
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    ctx.result.replanned += 1;
    return false;
  }
  await advanceChain(ctx, e);
  return true;
}

/** Re-queues a failed-email entry in a later slot through GSI2 only; `slot` is unchanged (F-05). */
async function requeue(ctx: Ctx, e: Entry, attempts: number): Promise<void> {
  const delayMs = SLOT_MS * 2 ** (attempts - 1);
  const retrySlot = nextSlotAfter(new Date(ctx.now.getTime() + delayMs));
  const index = gsi2.slot(retrySlot, ctx.sub, e.sk);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.userProfile(ctx.sub).PK, SK: e.sk },
        UpdateExpression:
          'SET #attempts = :attempts, retrySlot = :r, GSI2PK = :g2pk, GSI2SK = :g2sk, #outcomes = :o',
        ConditionExpression: GUARD,
        ExpressionAttributeNames: {
          '#status': 'status',
          '#slot': 'slot',
          '#attempts': 'attempts',
          '#outcomes': 'outcomes',
        },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':slot': e.slot,
          ':attempts': attempts,
          ':r': retrySlot,
          ':g2pk': index.GSI2PK,
          ':g2sk': index.GSI2SK,
          ':o': e.outcomes,
        },
      }),
    );
    ctx.result.requeued += 1;
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    ctx.result.replanned += 1;
    return;
  }
  await advanceChain(ctx, e);
}

/** Lazy re-plan move (5.3): the new slot is in the future. */
async function moveEntry(
  ctx: Ctx,
  e: Entry,
  send: { sendAt: Date; sendAtUtc: string; slot: string },
): Promise<void> {
  const index = gsi2.slot(send.slot, ctx.sub, e.sk);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.userProfile(ctx.sub).PK, SK: e.sk },
        UpdateExpression:
          'SET sendAtUtc = :sendAt, #slot = :newSlot, GSI2PK = :g2pk, GSI2SK = :g2sk, computedWith = :cw, expiresAt = :ttl REMOVE retrySlot',
        ConditionExpression: GUARD,
        ExpressionAttributeNames: { '#status': 'status', '#slot': 'slot' },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':slot': e.slot,
          ':sendAt': send.sendAtUtc,
          ':newSlot': send.slot,
          ':g2pk': index.GSI2PK,
          ':g2sk': index.GSI2SK,
          ':cw': { timeZone: ctx.profile.timeZone, sendTime: ctx.profile.sendTime },
          ':ttl': ttlFrom(send.sendAt, TTL_SECONDS.pendingEntry),
        },
      }),
    );
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    ctx.result.replanned += 1;
  }
}

// ---------------------------------------------------------------------------
// Marker protocol (2.4)
// ---------------------------------------------------------------------------

interface Marker {
  state: string;
  reason?: string;
  attempts: number;
  at: string;
  /** Last transition (a retry `failed -> sending` restarts the 15-minute clock, CR-04). */
  updatedAt?: string;
  entrySks: string[];
}

const markerKey = (sub: string, slot: string) => keys.sentMarker(sub, slot, 'email');

const readMarker = async (sub: string, slot: string): Promise<Marker | undefined> => {
  const res = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: markerKey(sub, slot),
      ConsistentRead: true,
      ProjectionExpression: '#state, #reason, attempts, #at, updatedAt, entrySks',
      ExpressionAttributeNames: { '#state': 'state', '#reason': 'reason', '#at': 'at' },
    }),
  );
  const m = res.Item;
  if (m === undefined) return undefined;
  return {
    state: String(m.state),
    ...(str(m.reason) === undefined ? {} : { reason: str(m.reason)! }),
    attempts: typeof m.attempts === 'number' ? m.attempts : 1,
    at: String(m.at),
    ...(str(m.updatedAt) === undefined ? {} : { updatedAt: str(m.updatedAt)! }),
    entrySks: Array.isArray(m.entrySks) ? (m.entrySks as string[]) : [],
  };
};

/** `attribute_not_exists` put. True when this run created the marker. */
async function putMarker(
  ctx: Ctx,
  slot: string,
  state: 'sending' | 'skipped',
  reason: string | undefined,
  entrySks: string[],
  includesDigest: boolean,
): Promise<boolean> {
  const iso = ctx.now.toISOString();
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: {
          ...markerKey(ctx.sub, slot),
          entityType: 'SentMarker',
          state,
          ...(reason === undefined ? {} : { reason }),
          entrySks,
          includesDigest,
          attempts: 1,
          at: iso,
          updatedAt: iso,
          expiresAt: ttlFrom(ctx.now, TTL_SECONDS.sentMarker),
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return true;
  } catch (error) {
    if (isConditionFailed(error)) return false;
    throw error;
  }
}

/** `sending -> sent | skipped | failed`: unconditional update by the run that owns the marker. */
async function setMarker(
  ctx: Ctx,
  slot: string,
  state: 'sent' | 'skipped' | 'failed',
  extra: { reason?: string; messageId?: string | undefined },
): Promise<void> {
  await getDocClient().send(
    new UpdateCommand({
      TableName: mainTableName(),
      Key: markerKey(ctx.sub, slot),
      UpdateExpression: `SET #state = :s, updatedAt = :now${
        extra.reason === undefined ? '' : ', #reason = :r'
      }${extra.messageId === undefined ? '' : ', sesMessageId = :m'}`,
      ExpressionAttributeNames: {
        '#state': 'state',
        ...(extra.reason === undefined ? {} : { '#reason': 'reason' }),
      },
      ExpressionAttributeValues: {
        ':s': state,
        ':now': ctx.now.toISOString(),
        ...(extra.reason === undefined ? {} : { ':r': extra.reason }),
        ...(extra.messageId === undefined ? {} : { ':m': extra.messageId }),
      },
    }),
  );
}

/** `failed -> sending` for a later attempt: `#state = :failed AND attempts < :three`. False when not taken. */
async function retryMarker(
  ctx: Ctx,
  slot: string,
  entrySks: string[],
  includesDigest: boolean,
): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: markerKey(ctx.sub, slot),
        UpdateExpression:
          'SET #state = :sending, attempts = attempts + :one, entrySks = :sks, includesDigest = :d, updatedAt = :now',
        ConditionExpression: '#state = :failed AND attempts < :three',
        ExpressionAttributeNames: { '#state': 'state' },
        ExpressionAttributeValues: {
          ':sending': 'sending',
          ':failed': 'failed',
          ':one': 1,
          ':three': MAX_EMAIL_ATTEMPTS,
          ':sks': entrySks,
          ':d': includesDigest,
          ':now': ctx.now.toISOString(),
        },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionFailed(error)) return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// The group
// ---------------------------------------------------------------------------

/** Expected local send date of an entry from its occurrence (CL-18 "a localDate that does not match"). */
function expectedLocalDate(
  e: Entry,
  occ: { dueDate: string; snoozedUntil: string | null },
): string | undefined {
  const lead = parseLeadSeg(e.sk.slice(e.sk.lastIndexOf('#') + 1));
  if (lead === 'F1') return shiftDate(occ.dueDate, { days: 1 });
  if (lead === 'F7') return shiftDate(occ.dueDate, { days: 7 });
  if (lead === 'SNOOZE') return occ.snoozedUntil ?? undefined;
  return shiftDate(occ.dueDate, { days: -lead });
}

const leadDaysOf = (e: Entry): number | undefined => {
  const lead = parseLeadSeg(e.sk.slice(e.sk.lastIndexOf('#') + 1));
  return typeof lead === 'number' ? lead : undefined;
};

const DOSE_TITLE_KEY = 'notifications.dose.due';

const NOTIF_TYPE: Record<string, { type: string; titleKey: string }> = {
  reminder: { type: 'reminder', titleKey: 'notifications.reminder.lead' },
  followup: { type: 'reminder_followup', titleKey: 'notifications.reminder.followup' },
  snooze: { type: 'reminder_snooze', titleKey: 'notifications.reminder.snooze' },
};

/**
 * Processes the entries of one user read in a slot (`sks` are entry sort keys under `USER#<sub>`).
 * Idempotent: a retried or concurrent call finds terminal entries, existing notifications and existing markers.
 */
export async function processUserGroup(
  sub: string,
  sks: readonly string[],
  deps: SenderDeps,
): Promise<GroupResult> {
  await deps.groupPace();
  const now = deps.now();
  const result = emptyResult();
  const profile = await readProfile(sub);
  const pk = keys.userProfile(sub).PK;
  const fetched = await batchGet(
    sks.map((SK) => ({ PK: pk, SK })),
    'PK, SK, #kind, #slot, retrySlot, #channels, localDate, #localTime, occurrenceId, petId, #attempts, #outcomes, computedWith, #status, expiresAt, tripId, params',
    {
      '#kind': 'kind',
      '#slot': 'slot',
      '#channels': 'channels',
      '#localTime': 'localTime',
      '#attempts': 'attempts',
      '#outcomes': 'outcomes',
      '#status': 'status',
    },
  );
  const nowSec = Math.floor(now.getTime() / 1000);
  const pending = [...fetched.values()].filter(
    (i) => i.status === 'pending' && !(typeof i.expiresAt === 'number' && i.expiresAt <= nowSec),
  );
  // 10.3 rule 1 (CR-05): an entry queued in a future slot (moved after the sweep's eventually consistent read) gets no
  // write at all; it is delivered in its own partition. A stale entry in an old slot passes (its slot is in the past).
  const currentSlot = slotFloor(now);
  const entries = pending
    .filter((i) => {
      const queued = str(i.retrySlot) ?? str(i.slot);
      if (queued === undefined || queued <= currentSlot) return true;
      result.deferred += 1;
      return false;
    })
    .map(toEntry);
  if (entries.length === 0) {
    if (result.deferred > 0) logGroup(result);
    return result;
  }

  const fallback: Profile = {
    status: 'missing',
    timeZone: DEFAULT_TIME_ZONE,
    sendTime: DEFAULT_SEND_TIME,
    language: 'fr',
    emailReminders: false,
    weeklyDigest: false,
    overdueFollowUps: false,
    suppressed: false,
  };
  const ctx: Ctx = {
    sub,
    deps,
    now,
    profile: profile ?? fallback,
    result,
    accountRead: false,
    doses: new Map(),
    chained: new Set(),
  };

  // 1. user not active (deleting, disabled, missing): skip everything, write nothing else (FR-024, US-011).
  if (profile?.status !== 'active') {
    for (const e of entries)
      await finalise(ctx, e, skipAll(e, 'USER_NOT_ACTIVE'), 'USER_NOT_ACTIVE');
    return result;
  }

  // 2. lazy re-plan (5.3, F-02)
  const live: Entry[] = [];
  const isStale = (e: Entry): boolean =>
    e.computedWith !== undefined &&
    (e.computedWith.timeZone !== profile.timeZone || e.computedWith.sendTime !== profile.sendTime);
  // A stale dose entry is re-planned with the dose engine's `doseSendSlot` (A3), never with plain `localToUtc`: the
  // series of the stale lead-0 entries are read first.
  const staleSeries = await batchGet(
    entries.flatMap((e) =>
      isStale(e) && e.occurrenceId !== undefined && e.sk.endsWith('#L000')
        ? [
            keys.reminderSeries(
              decodeOccurrenceRef(e.occurrenceId).petId,
              decodeOccurrenceRef(e.occurrenceId).seriesId,
            ),
          ]
        : [],
    ),
    DOSE_SERIES_PROJECTION,
    { '#kind': 'kind' },
  );
  const resend = (e: Entry) => {
    if (e.occurrenceId !== undefined && e.sk.endsWith('#L000')) {
      const ref = decodeOccurrenceRef(e.occurrenceId);
      const key = keys.reminderSeries(ref.petId, ref.seriesId);
      const series = staleSeries.get(`${key.PK}|${key.SK}`);
      if (series?.kind === 'dose') {
        const dose = doseSendOf(sub, series, ref.seq, profile);
        if (dose !== null) return { send: dose, dose: ref };
      }
    }
    return {
      send: computeSend(e.localDate, e.localTime ?? profile.sendTime, profile.timeZone),
      dose: undefined,
    };
  };
  for (const e of entries) {
    if (!isStale(e)) {
      live.push(e);
      continue;
    }
    const { send, dose } = resend(e);
    if (send.slot === e.slot) live.push(e);
    else if (send.slot > currentSlot) await moveEntry(ctx, e, send);
    else if (slotToDate(send.slot).getTime() >= now.getTime() - CATCH_UP_MS) {
      e.eff = send.slot;
      live.push(e);
    } else {
      if (dose !== undefined) ctx.doses.set(e.sk, dose);
      await finalise(ctx, e, skipAll(e, 'TOO_LATE'), 'TOO_LATE');
    }
  }
  if (live.length === 0) return result;

  // 3. per-entry checks
  const today = todayInZone(profile.timeZone, now);
  const refs = live.flatMap((e) =>
    e.occurrenceId === undefined ? [] : [{ e, ref: decodeOccurrenceRef(e.occurrenceId) }],
  );
  const related = await batchGet(
    refs.flatMap(({ ref }) => [
      keys.reminderOccurrence(ref),
      keys.reminderSeries(ref.petId, ref.seriesId),
      keys.pet(ref.petId),
    ]),
    'PK, SK, #state, #status, #name, title, dueDate, dueTime, snoozedUntil, ownerId, #kind, dosageText, #channels, sourceTripId',
    {
      '#state': 'state',
      '#status': 'status',
      '#name': 'name',
      '#kind': 'kind',
      '#channels': 'channels',
    },
  );

  // 010 (D11, CL-16): the trips behind `trip` series and `trip_change` entries, one batch read.
  const tripIdOfEntry = (e: Entry): string | undefined =>
    e.tripId ?? /^NE#TRIPCHG#([^#]+)#/.exec(e.sk)?.[1];
  const tripIds = new Set<string>();
  for (const e of live) {
    if (e.kind === 'trip_change') {
      const id = tripIdOfEntry(e);
      if (id !== undefined) tripIds.add(id);
    }
  }
  for (const { ref } of refs) {
    const k = keys.reminderSeries(ref.petId, ref.seriesId);
    const series = related.get(`${k.PK}|${k.SK}`);
    if (isTripSeriesKind(series?.kind) && str(series?.sourceTripId) !== undefined)
      tripIds.add(str(series!.sourceTripId)!);
  }
  const trips = await batchGet(
    [...tripIds].map((id) => keys.travelPlan(sub, id)),
    'PK, SK, latest',
    {},
  );
  const tripOf = (id: string) => {
    const k = keys.travelPlan(sub, id);
    return trips.get(`${k.PK}|${k.SK}`);
  };
  const overallOf = (trip: Item | undefined): string | undefined => {
    const latest = trip?.latest as { overall?: unknown } | undefined;
    return typeof latest?.overall === 'string' ? latest.overall : undefined;
  };

  const deliverable: Deliverable[] = [];
  for (const e of live) {
    // 010: handled before the occurrence path (it has no occurrence, else `NOT_PENDING`); email only.
    if (e.kind === 'trip_change') {
      const tripId = tripIdOfEntry(e);
      if (tripId === undefined || tripOf(tripId) === undefined) {
        await finalise(ctx, e, skipAll(e, 'TRIP_GONE'), 'TRIP_GONE');
        continue;
      }
      const p = e.params ?? {};
      deliverable.push({
        entry: { ...e, channels: new Set([...e.channels].filter((c) => c === 'email')) },
        trip: {
          tripId,
          destination: str(p.destination) ?? '',
          from: str(p.from) ?? '',
          to: str(p.to) ?? '',
          reasonItem: typeof p.reasonItem === 'string' ? p.reasonItem : undefined,
        },
      });
      continue;
    }
    if (e.kind === 'digest') {
      if (!profile.weeklyDigest)
        await finalise(ctx, e, skipAll(e, 'EMAIL_DISABLED'), 'EMAIL_DISABLED');
      else deliverable.push({ entry: e });
      continue;
    }
    const reason = (() => {
      if (e.occurrenceId === undefined) return { reason: 'NOT_PENDING' };
      const ref = decodeOccurrenceRef(e.occurrenceId);
      const occ = related.get(
        `${keys.reminderOccurrence(ref).PK}|${keys.reminderOccurrence(ref).SK}`,
      );
      const series = related.get(
        `${keys.reminderSeries(ref.petId, ref.seriesId).PK}|${keys.reminderSeries(ref.petId, ref.seriesId).SK}`,
      );
      const pet = related.get(`${keys.pet(ref.petId).PK}|${keys.pet(ref.petId).SK}`);
      if (series?.state !== 'active' || occ?.state !== 'pending') return { reason: 'NOT_PENDING' };
      const view = {
        dueDate: String(occ.dueDate),
        snoozedUntil: str(occ.snoozedUntil) ?? null,
      };
      if (e.kind !== 'snooze' && view.snoozedUntil !== null && e.localDate < view.snoozedUntil) {
        return { reason: 'SNOOZED' };
      }
      if (expectedLocalDate(e, view) !== e.localDate) return { reason: 'NOT_PENDING' };
      // CR-07: the trip of a `trip` / `trip_deadline` series is gone (a delete whose series cancel failed): skip.
      if (
        isTripSeriesKind(series.kind) &&
        str(series.sourceTripId) !== undefined &&
        tripOf(str(series.sourceTripId)!) === undefined
      ) {
        return { reason: 'TRIP_GONE' };
      }
      // CR3-01: the pet of a `trip_deadline` series left the trip (a pet removal whose series cancel failed): skip.
      if (series.kind === 'trip_deadline' && str(series.sourceTripId) !== undefined) {
        const tripPets = tripOf(str(series.sourceTripId)!)?.petIds;
        if (Array.isArray(tripPets) && !tripPets.includes(ref.petId)) {
          return { reason: 'PET_NOT_IN_TRIP' };
        }
      }
      if (pet?.status !== 'active' || pet.ownerId !== sub) return { reason: 'PET_NOT_ACTIVE' };
      if (e.kind === 'followup' && !profile.overdueFollowUps)
        return { reason: 'FOLLOWUPS_DISABLED' };
      return {
        data: {
          petName: str(pet.name) ?? '',
          title: str(occ.title) ?? '',
          dueDate: view.dueDate,
          ...(str(occ.dueTime) === undefined ? {} : { dueTime: str(occ.dueTime)! }),
          snoozedUntil: view.snoozedUntil,
          ...(series.kind === 'trip' && str(series.sourceTripId) !== undefined
            ? overallOf(tripOf(str(series.sourceTripId)!)) === undefined
              ? {}
              : { readiness: overallOf(tripOf(str(series.sourceTripId)!))! }
            : {}),
          ...(series.kind === 'dose' && str(series.dosageText) !== undefined
            ? { dosageText: str(series.dosageText)! }
            : {}),
        },
        dose:
          series.kind === 'dose'
            ? { petId: ref.petId, seriesId: ref.seriesId, seq: ref.seq }
            : undefined,
        // M-2: the entry of a dose was planned with the channels of that moment; the owner may have turned the
        // emails off since (course edit). Send only on the channels the series still has.
        channels:
          series.kind === 'dose' && series.channels instanceof Set
            ? new Set([...e.channels].filter((c) => (series.channels as Set<string>).has(c)))
            : undefined,
      };
    })();
    if (reason.reason !== undefined)
      await finalise(ctx, e, skipAll(e, reason.reason), reason.reason);
    else if (reason.data !== undefined) {
      // NOT_PENDING and PET_NOT_ACTIVE never reach here: their entries are not registered, so the chain stays put.
      if (reason.dose !== undefined) ctx.doses.set(e.sk, reason.dose);
      deliverable.push({
        entry: reason.channels === undefined ? e : { ...e, channels: reason.channels },
        data: reason.data,
      });
    }
  }

  // 4 to 6 per planned slot, oldest first (a retried entry keeps its own slot, never merged with another)
  const bySlot = new Map<string, Deliverable[]>();
  for (const d of deliverable) bySlot.set(d.entry.eff, [...(bySlot.get(d.entry.eff) ?? []), d]);
  for (const slot of [...bySlot.keys()].sort()) {
    await processSlot(ctx, slot, bySlot.get(slot) ?? [], today);
  }

  logGroup(result);
  return result;
}

const isTripSeriesKind = (kind: unknown): boolean => kind === 'trip' || kind === 'trip_deadline';

const logGroup = (result: GroupResult): void => {
  logger.info('sender group processed', {
    event: 'SenderGroup',
    entries: result.entries,
    skipped: result.skipped,
    inapp: result.inapp,
    emailsSent: result.emailsSent,
    requeued: result.requeued,
    replanned: result.replanned,
    parked: result.parked,
    deferred: result.deferred,
    stuck: result.stuck,
  });
};

const skipAll = (e: Entry, reason: string): Record<string, string> =>
  Object.fromEntries([...e.channels].map((c) => [c, `skipped:${reason}`]));

const stateLabel = (d: Deliverable, today: string): ReminderEmailState =>
  occurrenceState(
    {
      state: 'pending',
      dueDate: d.data?.dueDate ?? today,
      snoozedUntil: d.data?.snoozedUntil ?? null,
    },
    today,
  );

async function readAccount(ctx: Ctx): Promise<AccountEmail | undefined> {
  if (!ctx.accountRead) {
    ctx.account = await ctx.deps.getEmail(ctx.sub);
    ctx.accountRead = true;
  }
  return ctx.account;
}

/** Terminal status of one deliverable entry; the digest also schedules next Monday's entry (5.5 step 6). */
async function settleOne(ctx: Ctx, d: Deliverable, email?: string): Promise<void> {
  const outcomes = { ...d.entry.outcomes, ...(email === undefined ? {} : { email }) };
  const ok = await finalise(ctx, d.entry, outcomes);
  if (ok && d.entry.kind === 'digest') {
    await scheduleNextDigest(
      ctx.sub,
      { timeZone: ctx.profile.timeZone, sendTime: ctx.profile.sendTime },
      d.entry.localDate,
      ctx.now,
    );
  }
}

async function settleMany(ctx: Ctx, list: Deliverable[], email: string): Promise<void> {
  for (const d of list) await settleOne(ctx, d, email);
}

async function processSlot(
  ctx: Ctx,
  slot: string,
  list: Deliverable[],
  today: string,
): Promise<void> {
  const { sub, profile } = ctx;

  // 4. in-app: one grouped transaction
  const inapp = list.filter(
    (d) =>
      d.data !== undefined && d.entry.channels.has('inapp') && d.entry.outcomes.inapp === undefined,
  );
  const inputs: NotificationInput[] = inapp.map((d) => {
    const e = d.entry;
    const meta = NOTIF_TYPE[e.kind] ?? NOTIF_TYPE.reminder!;
    const lead = leadDaysOf(e);
    const dosage = d.data!.dosageText;
    // A dose (CL-09): its own title key; the dosage travels as a param, byte for byte (DISC-5 is in the catalogue).
    const dose = dosage !== undefined && d.data!.dueTime !== undefined;
    return {
      sub,
      type: meta.type,
      at: slotToDate(slot).toISOString(),
      dedupeKey: `${e.sk}#${slot}`,
      titleKey: dose ? DOSE_TITLE_KEY : meta.titleKey,
      params: {
        occurrenceId: e.occurrenceId ?? '',
        dueDate: d.data!.dueDate,
        ...(dose ? { dueTime: d.data!.dueTime!, dosageText: dosage } : {}),
        ...(lead === undefined || dose ? {} : { leadDays: lead }),
        ...(d.data!.readiness === undefined ? {} : { readiness: d.data!.readiness }),
        petName: d.data!.petName,
        title: d.data!.title,
      },
      link: `/app/calendar?occurrence=${encodeURIComponent(e.occurrenceId ?? '')}`,
      ...(e.petId === undefined ? {} : { petId: e.petId }),
      now: ctx.now,
    };
  });
  if (inputs.length > 0) {
    await writeNotifications(sub, inputs);
    ctx.result.inapp += inputs.length;
    for (const d of inapp) d.entry.outcomes = { ...d.entry.outcomes, inapp: 'sent' };
  }

  // 5. email
  let emailList = list.filter(
    (d) => d.entry.channels.has('email') && d.entry.outcomes.email === undefined,
  );
  // entries without an email to send are final now
  for (const d of list) if (!emailList.includes(d)) await settleOne(ctx, d);
  if (emailList.length === 0) return;

  const entrySkOf = (l: Deliverable[]): string[] => l.map((d) => d.entry.sk);

  // email-level conditions
  let skip: string | undefined;
  if (!profile.emailReminders) skip = 'EMAIL_DISABLED';
  else if (profile.suppressed) skip = 'SUPPRESSED';
  else {
    const account = await readAccount(ctx);
    if (!account?.verified) skip = 'EMAIL_UNVERIFIED';
  }
  if (skip !== undefined) {
    const created = await putMarker(ctx, slot, 'skipped', skip, entrySkOf(emailList), false);
    if (created) return settleMany(ctx, emailList, `skipped:${skip}`);
    return handleExisting(ctx, slot, emailList, skip);
  }

  // digest content (AP-22); empty -> skipped: empty, no email for it
  const digestEntry = emailList.find((d) => d.entry.kind === 'digest');
  let digest: DigestSection | undefined;
  if (digestEntry !== undefined) {
    const content = await computeDigest(sub, profile.timeZone, ctx.now);
    if (isDigestEmpty(content)) {
      emailList = emailList.filter((d) => d !== digestEntry);
      await settleOne(ctx, digestEntry, 'skipped:empty');
      if (emailList.length === 0) return;
    } else {
      digest = content;
    }
  }
  const includesDigest = digest !== undefined;
  const sks = entrySkOf(emailList);

  // 10.2 B: read the account and render BEFORE the marker, so a Cognito, SSM or render error leaves no `sending`
  // marker and the retry can still send. Only `sendPace()` runs between the marker write and `deliver()`.
  const account = await readAccount(ctx);
  const items: ReminderEmailItem[] = emailList
    .filter((d) => d.data !== undefined)
    .map((d) => ({
      occurrenceId: d.entry.occurrenceId ?? '',
      petId: d.entry.petId ?? '',
      petName: d.data!.petName,
      title: d.data!.title,
      dueDate: d.data!.dueDate,
      ...(d.data!.dueTime === undefined ? {} : { dueTime: d.data!.dueTime }),
      ...(d.data!.dosageText === undefined ? {} : { dosageText: d.data!.dosageText }),
      state: stateLabel(d, today),
    }));
  const content = renderReminderEmail({
    lang: profile.language,
    timeZone: profile.timeZone,
    webBase: ctx.deps.config.webBase,
    apiBase: ctx.deps.config.apiBase,
    token: await signUnsubscribeToken(sub, ctx.now),
    env: ctx.deps.config.env,
    items,
    digest,
    tripChanges: emailList.flatMap((d) => (d.trip === undefined ? [] : [d.trip])),
  });

  // marker protocol
  const created = await putMarker(ctx, slot, 'sending', undefined, sks, includesDigest);
  let attempts = 1;
  if (!created) {
    const existing = await readMarker(sub, slot);
    if (existing === undefined) throw new MarkerMissingError();
    if (existing.state !== 'failed') {
      return handleExisting(ctx, slot, emailList, undefined, existing);
    }
    if (existing.attempts >= MAX_EMAIL_ATTEMPTS) {
      return settleMany(ctx, emailList, 'skipped:SES_ERROR');
    }
    // lost the race: another live run holds `sending` since just now
    if (!(await retryMarker(ctx, slot, sks, includesDigest))) {
      return settleUnknown(ctx, slot, emailList);
    }
    attempts = existing.attempts + 1;
  }

  if (ctx.deps.capture === true) {
    ctx.result.rendered.push({
      subject: content.subject,
      text: content.text,
      html: content.html,
      headers: { ...content.headers },
      slot,
    });
    await setMarker(ctx, slot, 'skipped', { reason: 'TEST_CAPTURE' });
    return settleMany(ctx, emailList, 'skipped:TEST_CAPTURE');
  }

  await ctx.deps.sendPace();
  const delivery = await ctx.deps.mailer.deliver({
    to: account?.email ?? '',
    label: content.kind,
    content,
    headers: content.headers,
    tags: content.tags,
  });

  if (delivery.outcome === 'sent') {
    await setMarker(ctx, slot, 'sent', { messageId: delivery.messageId });
    ctx.result.emailsSent += 1;
    return settleMany(ctx, emailList, 'sent');
  }
  if (delivery.outcome === 'skipped') {
    await setMarker(ctx, slot, 'skipped', { reason: delivery.reason });
    return settleMany(ctx, emailList, `skipped:${delivery.reason}`);
  }
  if (!delivery.answered) {
    // F-06: the email may have been accepted. Leave `sending`, never resend; move the entries aside (10.2 B).
    logger.warn('SES outcome unknown', {
      event: 'SesOutcomeUnknown',
      errorName: delivery.errorName,
    });
    metrics.addMetric('SesOutcomeUnknown', MetricUnit.Count, 1);
    return settleUnknown(ctx, slot, emailList);
  }
  // SES answered with an error: `failed`, then a re-queue (<3 attempts, slot <= 24 h) or SES_ERROR
  await setMarker(ctx, slot, 'failed', { reason: `SES_ERROR:${delivery.errorName}` });
  const tooOld = slotToDate(emailList[0]!.entry.slot).getTime() < ctx.now.getTime() - CATCH_UP_MS;
  if (attempts >= MAX_EMAIL_ATTEMPTS || tooOld) {
    return settleMany(ctx, emailList, 'skipped:SES_ERROR');
  }
  for (const d of emailList) await requeue(ctx, d.entry, attempts);
}

/**
 * The email outcome of this group is unknown (10.2 B): SES timed out, or the marker is `sending`, or the marker cannot
 * be read or taken. NEVER resends. `marker` is the existing `sending` marker; without it, this run has just called SES
 * (or the marker is unknown) and the age starts now.
 *  - marker older than 15 minutes: stuck. No SES call; each entry gets `email: skipped:SES_UNKNOWN` (status `sent`
 *    when its in-app was delivered, else `skipped` / `SES_UNKNOWN`). The marker stays `sending` as evidence;
 *  - otherwise the entries are moved aside to the first slot after the marker is 15 minutes old.
 */
async function settleUnknown(
  ctx: Ctx,
  slot: string,
  emailList: Deliverable[],
  marker?: Marker,
): Promise<void> {
  const nowMs = ctx.now.getTime();
  const parsed = marker === undefined ? nowMs : Date.parse(marker.updatedAt ?? marker.at);
  const touched = Number.isFinite(parsed) ? parsed : 0; // an unreadable timestamp counts as old
  if (nowMs - touched > STUCK_SENDING_MS) {
    ctx.result.stuck = true;
    logger.error('StuckSending', { event: 'StuckSending', slot });
    metrics.addMetric('StuckSending', MetricUnit.Count, 1);
    await settleMany(ctx, emailList, 'skipped:SES_UNKNOWN');
    return;
  }
  const retrySlot = nextSlotAfter(new Date(Math.max(nowMs, touched + STUCK_SENDING_MS)));
  for (const d of emailList) await moveAside(ctx, d.entry, retrySlot);
}

/** Moves an entry to a later queue slot through GSI2 only; `slot`, `attempts`, `groupFailures` are unchanged. */
async function moveAside(ctx: Ctx, e: Entry, retrySlot: string): Promise<void> {
  const index = gsi2.slot(retrySlot, ctx.sub, e.sk);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.userProfile(ctx.sub).PK, SK: e.sk },
        UpdateExpression: 'SET retrySlot = :r, GSI2PK = :g2pk, GSI2SK = :g2sk, #outcomes = :o',
        ConditionExpression: GUARD,
        ExpressionAttributeNames: {
          '#status': 'status',
          '#slot': 'slot',
          '#outcomes': 'outcomes',
        },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':slot': e.slot,
          ':r': retrySlot,
          ':g2pk': index.GSI2PK,
          ':g2sk': index.GSI2SK,
          ':o': e.outcomes,
        },
      }),
    );
    ctx.result.parked += 1;
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    ctx.result.replanned += 1;
    return;
  }
  await advanceChain(ctx, e);
}

/**
 * 10.3 rule 2: an entry that a `sent` or `skipped` marker does not list is re-planned to the next slot, where it gets
 * that slot's marker and joins the user's other entries (FR-102). `outcomes` keeps the in-app `sent` (the in-app dedupe
 * key changes with the slot); `computedWith` stops the lazy re-plan from pulling it back; `expiresAt` is unchanged.
 */
async function deferEntry(ctx: Ctx, e: Entry): Promise<void> {
  const next = nextSlotAfter(ctx.now);
  const index = gsi2.slot(next, ctx.sub, e.sk);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.userProfile(ctx.sub).PK, SK: e.sk },
        UpdateExpression:
          'SET #slot = :next, sendAtUtc = :nextIso, GSI2PK = :g2pk, GSI2SK = :g2sk, computedWith = :cw, #outcomes = :o REMOVE retrySlot',
        ConditionExpression: GUARD,
        ExpressionAttributeNames: {
          '#status': 'status',
          '#slot': 'slot',
          '#outcomes': 'outcomes',
        },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':slot': e.slot,
          ':next': next,
          ':nextIso': slotToDate(next).toISOString(),
          ':g2pk': index.GSI2PK,
          ':g2sk': index.GSI2SK,
          ':cw': { timeZone: ctx.profile.timeZone, sendTime: ctx.profile.sendTime },
          ':o': e.outcomes,
        },
      }),
    );
    ctx.result.deferred += 1;
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    ctx.result.replanned += 1;
    return;
  }
  await advanceChain(ctx, e);
}

/**
 * The marker lost between a failed `attribute_not_exists` put and the consistent read (it cannot happen: the marker
 * TTL is 30 days). Thrown so the group is parked and ends `SENDER_ERROR` after 3 tries (10.2 A), never looped (CR-16).
 */
class MarkerMissingError extends Error {
  constructor() {
    super('email marker missing after a failed put');
    this.name = 'MarkerMissingError';
  }
}

/** 10.3 rule 2 for one entry that the existing marker does not list. */
async function deferUnlisted(
  ctx: Ctx,
  d: Deliverable,
  skipReason: string | undefined,
): Promise<void> {
  if (skipReason !== undefined) await settleOne(ctx, d, `skipped:${skipReason}`);
  else if (slotToDate(d.entry.slot).getTime() < ctx.now.getTime() - CATCH_UP_MS) {
    await settleOne(ctx, d, 'skipped:TOO_LATE');
  } else await deferEntry(ctx, d.entry);
}

/** An existing marker: finalise from it, defer what it does not list, or settle an unknown outcome. */
async function handleExisting(
  ctx: Ctx,
  slot: string,
  emailList: Deliverable[],
  skipReason: string | undefined,
  known?: Marker,
): Promise<void> {
  const marker = known ?? (await readMarker(ctx.sub, slot));
  if (marker === undefined) throw new MarkerMissingError();
  if (marker.state === 'sent' || marker.state === 'skipped') {
    // F-06: a run crashed after SES and before the entry updates: finalise from `entrySks`, no SES call.
    const listed = new Set(marker.entrySks);
    const own = emailList.filter((d) => listed.has(d.entry.sk));
    const other = emailList.filter((d) => !listed.has(d.entry.sk));
    await settleMany(
      ctx,
      own,
      marker.state === 'sent' ? 'sent' : `skipped:${marker.reason ?? skipReason ?? 'NOT_PENDING'}`,
    );
    // 10.3 rule 2: entries the marker does not list are never lost.
    for (const d of other) await deferUnlisted(ctx, d, skipReason);
    return;
  }
  if (marker.state === 'sending') {
    // CR-15: only the entries the `sending` marker lists are part of the unknown email. The others never reached SES:
    // rule 2 (a skip reason, TOO_LATE, or deferred to the next slot).
    const listed = new Set(marker.entrySks);
    const own = emailList.filter((d) => listed.has(d.entry.sk));
    const other = emailList.filter((d) => !listed.has(d.entry.sk));
    if (own.length > 0) await settleUnknown(ctx, slot, own, marker);
    for (const d of other) await deferUnlisted(ctx, d, skipReason);
    return;
  }
  // marker.state === 'failed'. CR-16: the only caller that can see a `failed` marker here is the skip path of
  // `processSlot`, which always passes a `skipReason`; the send path handles `failed` itself (retryMarker) and hands
  // over non-failed markers only. Without a reason this is a programming error: fail the group (parked, 3 tries).
  if (skipReason === undefined)
    throw new Error('handleExisting: failed marker without a skip reason');
  await setMarker(ctx, slot, 'skipped', { reason: skipReason });
  return settleMany(ctx, emailList, `skipped:${skipReason}`);
}

// ---------------------------------------------------------------------------
// A group that threw (10.2 A), called by the sweep
// ---------------------------------------------------------------------------

export interface ParkResult {
  /** Entries re-queued for another try. */
  parked: number;
  /** Entries finalised (`SENDER_ERROR`: third failure, planned slot older than 24 h, or malformed). */
  finalised: number;
  /** Entries left alone (finalised, re-planned or moved meanwhile, F-08). */
  left: number;
}

const toStringSet = (v: unknown): string[] =>
  v instanceof Set ? [...(v as Set<string>)] : Array.isArray(v) ? (v as string[]) : [];

/**
 * Moves the entries of a failed group aside, one entry at a time. `readPk` is the GSI2 partition the sweep read
 * (`SLOT#<slot>#<shard>`). The guard is the GSI2 key ("still queued where I read it") plus the 24 h window and the
 * failure counter. On a failed condition the entry is finalised `SENDER_ERROR` unless it was finalised, re-planned or
 * moved meanwhile. Any other error is thrown (the sweep then halts the run).
 */
export async function parkFailedGroup(
  sub: string,
  sks: readonly string[],
  readPk: string,
  now: Date,
): Promise<ParkResult> {
  const result: ParkResult = { parked: 0, finalised: 0, left: 0 };
  const pk = keys.userProfile(sub).PK;
  const retrySlot = nextSlotAfter(new Date(now.getTime() + GROUP_RETRY_DELAY_MS));
  const oldest = slotFloor(new Date(now.getTime() - CATCH_UP_MS));
  for (const sk of sks) {
    const index = gsi2.slot(retrySlot, sub, sk);
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: { PK: pk, SK: sk },
          UpdateExpression:
            'SET GSI2PK = :g2pk, GSI2SK = :g2sk, retrySlot = :r ADD groupFailures :one',
          ConditionExpression:
            '#status = :pending AND GSI2PK = :readPk AND #slot >= :oldest AND (attribute_not_exists(groupFailures) OR groupFailures < :lastTry)',
          ExpressionAttributeNames: { '#status': 'status', '#slot': 'slot' },
          ExpressionAttributeValues: {
            ':pending': 'pending',
            ':readPk': readPk,
            ':oldest': oldest,
            ':lastTry': MAX_GROUP_FAILURES - 1,
            ':r': retrySlot,
            ':g2pk': index.GSI2PK,
            ':g2sk': index.GSI2SK,
            ':one': 1,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }),
      );
      result.parked += 1;
      continue;
    } catch (error) {
      if (!isConditionFailed(error)) throw error;
      const old = conditionFailedItem(error);
      if (old?.status !== 'pending' || old.GSI2PK !== readPk) {
        result.left += 1; // finalised, re-planned or moved meanwhile (F-08)
        continue;
      }
      if (await finaliseSenderError(pk, sk, old, readPk, now)) result.finalised += 1;
      else result.left += 1;
    }
  }
  return result;
}

async function finaliseSenderError(
  pk: string,
  sk: string,
  old: Record<string, unknown>,
  readPk: string,
  now: Date,
): Promise<boolean> {
  const outcomes: Record<string, string> = {
    ...((old.outcomes as Record<string, string> | undefined) ?? {}),
  };
  for (const channel of toStringSet(old.channels)) {
    outcomes[channel] ??= 'skipped:SENDER_ERROR';
  }
  const sent = Object.values(outcomes).includes('sent');
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: pk, SK: sk },
        UpdateExpression: `SET #status = :st, #outcomes = :o, sentAt = :now, expiresAt = :ttl${
          sent ? '' : ', #reason = :r'
        } REMOVE GSI2PK, GSI2SK, retrySlot ADD groupFailures :one`,
        ConditionExpression: '#status = :pending AND GSI2PK = :readPk',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#outcomes': 'outcomes',
          ...(sent ? {} : { '#reason': 'reason' }),
        },
        ExpressionAttributeValues: {
          ':pending': 'pending',
          ':readPk': readPk,
          ':st': sent ? 'sent' : 'skipped',
          ':o': outcomes,
          ':now': now.toISOString(),
          ':ttl': ttlFrom(now, TTL_SECONDS.sentEntry),
          ':one': 1,
          ...(sent ? {} : { ':r': 'SENDER_ERROR' }),
        },
      }),
    );
    return true;
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
    return false;
  }
}
