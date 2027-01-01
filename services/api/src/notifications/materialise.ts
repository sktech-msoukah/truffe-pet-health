// Notification entries of the reminder domain (CL-18, CL-21; data-model sections 2.3, 3, 5.1) [FR-098] [FR-099]
// [FR-101] [FR-104] [NFR-006] [NFR-034].
// One entry per current occurrence x lead, written right after the occurrence change (never in the same transaction,
// data-model section 4). Keys are deterministic, so every function here is an idempotent replay:
//   writeEntries    puts planned entries (BatchWrite, overwrite);
//   replaceEntries  puts the new plan, deletes the pending entries of the occurrence that the plan no longer holds
//                   and leaves untouched the ones that did not change (a changed GSI2 key costs 2 index writes, F-01);
//   cancelEntries   deletes the entries of an occurrence, a series or a pet (Query on the SK prefix, no Scan);
//   digest entry    `NE#DIGEST#<monday>` (CL-21), put with `attribute_not_exists`.
// Logs carry ids and counts only.
import {
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  SK_PREFIX,
  TTL_SECONDS,
  decodeOccurrenceRef,
  encodeOccurrenceRef,
  gsi2,
  keys,
  padSeq,
  seg,
  slotFloor,
  ttlFrom,
} from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { computeSend, shiftDate } from '@truffe-pet-health/shared/time/index';
import {
  planEntries,
  type PlanOccurrence,
  type PlanSeriesKind,
} from '@truffe-pet-health/shared/time/index';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import { buildDoseEntryItem } from '../reminders/dose-plan.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { retryBackoff } from '../pets/common.ts';

export const DEFAULT_SEND_TIME = '09:00';
const BATCH_SIZE = 25;
const BATCH_ATTEMPTS = 5;
const MAX_QUERY_PAGES = 20;

export interface PlanningProfile {
  /** PROFILE.timeZone (IANA). */
  timeZone: string;
  /** PROFILE.notify.sendTime 'HH:MM'. */
  sendTime: string;
}

const isZone = (value: unknown): value is string => {
  if (typeof value !== 'string' || value === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** `GetItem PROFILE` (strongly consistent, never cached): the zone and the send time that entries are planned with. */
export async function readPlanningProfile(sub: string): Promise<PlanningProfile> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#tz, #notify',
      ExpressionAttributeNames: { '#tz': 'timeZone', '#notify': 'notify' },
      ConsistentRead: true,
    }),
  );
  const item = out.Item as { timeZone?: unknown; notify?: { sendTime?: unknown } } | undefined;
  const sendTime = item?.notify?.sendTime;
  return {
    timeZone: isZone(item?.timeZone) ? item.timeZone : DEFAULT_TIME_ZONE,
    sendTime:
      typeof sendTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)
        ? sendTime
        : DEFAULT_SEND_TIME,
  };
}

// ---------------------------------------------------------------------------
// Building entries (pure)
// ---------------------------------------------------------------------------

export interface OccurrenceEntryInput {
  sub: string;
  petId: string;
  seriesId: string;
  seq: number;
  occurrence: PlanOccurrence;
  leadDays: readonly number[];
  channels: readonly string[];
  profile: PlanningProfile;
  now: Date;
  /**
   * Kind of the owning series (005 CL-09, CL-10), default `reminder`. `appointment`: no F1/F7 follow-ups. `dose`: the
   * single lead-0 entry, built by the dose engine (`doseSeries` is then required).
   */
  seriesKind?: PlanSeriesKind | undefined;
  /** The stored dose series (only for `seriesKind: 'dose'`): the schedule that `doseSendSlot` needs (A3). */
  doseSeries?: PlainItem | undefined;
}

export type EntryItem = Record<string, unknown> & { PK: string; SK: string };

/** The entries of one occurrence (`planEntries`): pending, in their UTC slot, with the TTL `sendAt + 30 days`. */
export function buildEntryItems(input: OccurrenceEntryInput): EntryItem[] {
  const { sub, petId, seriesId, seq, profile, now } = input;
  const ref = { petId, seriesId, seq };
  if (input.seriesKind === 'dose') {
    // The dose branch has ONE source: `buildDoseEntryItem` (`doseSendSlot`, A3). Plain `localToUtc` slots would not be
    // strictly increasing across a DST gap.
    if (input.doseSeries === undefined) throw new RangeError('a dose entry needs its series');
    const dose = buildDoseEntryItem({ sub, series: input.doseSeries, seq, profile, now });
    return dose === null ? [] : [dose];
  }
  const planned = planEntries({
    occurrence: input.occurrence,
    leadDays: input.leadDays,
    channels: input.channels,
    timeZone: profile.timeZone,
    sendTime: profile.sendTime,
    now,
    ...(input.seriesKind === undefined ? {} : { seriesKind: input.seriesKind }),
  });
  return planned.map((p) => {
    const key = keys.notificationEntry(sub, ref, p.lead);
    return {
      ...key,
      ...gsi2.slot(p.slot, sub, key.SK),
      entityType: 'NotificationEntry',
      kind: p.kind,
      status: 'pending',
      channels: new Set(p.channels),
      petId,
      occurrenceId: encodeOccurrenceRef(ref),
      localDate: p.localDate,
      ...(p.timed ? { localTime: p.localTime } : {}),
      sendAtUtc: p.sendAtUtc,
      slot: p.slot,
      computedWith: { timeZone: profile.timeZone, sendTime: profile.sendTime },
      attempts: 0,
      expiresAt: ttlFrom(p.sendAt, TTL_SECONDS.pendingEntry),
      createdAt: now.toISOString(),
      version: 1,
    };
  });
}

export interface DoseSend {
  sendAt: Date;
  sendAtUtc: string;
  slot: string;
}

/** Projection of a series that a dose re-plan needs (`buildDoseEntryItem` reads these attributes). */
export const DOSE_SERIES_PROJECTION =
  'PK, SK, petId, #kind, doseSchedule, courseStart, anchorDate, courseEnd, channels';

/**
 * Send instant and slot of dose `seq` for a (new) profile, from the dose engine's own builder (A3), for the lazy and
 * the batch re-plan. The builder is asked with the epoch as its clock so that it never drops a slot that is already
 * past: the caller decides what to do with a past slot (TOO_LATE, catch-up). Null past the course end.
 */
export function doseSendOf(
  sub: string,
  series: PlainItem,
  seq: number,
  profile: PlanningProfile,
): DoseSend | null {
  const item = buildDoseEntryItem({ sub, series, seq, profile, now: new Date(0) });
  if (item === null) return null;
  return {
    sendAt: new Date(String(item.sendAtUtc)),
    sendAtUtc: String(item.sendAtUtc),
    slot: String(item.slot),
  };
}

// ---------------------------------------------------------------------------
// BatchWrite with the unprocessed-items loop
// ---------------------------------------------------------------------------

type WriteRequest = NonNullable<
  ConstructorParameters<typeof BatchWriteCommand>[0]['RequestItems']
>[string][number];

/** Writes the requests in chunks of 25; UnprocessedItems are retried (bounded, jittered), then 503. */
export async function batchWrite(requests: readonly WriteRequest[]): Promise<void> {
  const table = mainTableName();
  for (let i = 0; i < requests.length; i += BATCH_SIZE) {
    let pending: WriteRequest[] = requests.slice(i, i + BATCH_SIZE);
    for (let attempt = 1; pending.length > 0; attempt += 1) {
      const out = await getDocClient().send(
        new BatchWriteCommand({ RequestItems: { [table]: pending } }),
      );
      pending = out.UnprocessedItems?.[table] ?? [];
      if (pending.length === 0) break;
      if (attempt >= BATCH_ATTEMPTS) throw new ServiceUnavailableError();
      await retryBackoff(attempt);
    }
  }
}

// ---------------------------------------------------------------------------
// Reading entries (Query on the SK prefix, filter pending)
// ---------------------------------------------------------------------------

interface ExistingEntry {
  PK: string;
  SK: string;
  slot?: string;
  channels?: unknown;
  localDate?: string;
  localTime?: string;
  computedWith?: { timeZone?: string; sendTime?: string };
}

async function queryEntries(
  sub: string,
  prefix: string,
  options: { pendingOnly: boolean; full: boolean },
): Promise<ExistingEntry[]> {
  const out: ExistingEntry[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const names: Record<string, string> = {
      ...(options.pendingOnly ? { '#status': 'status' } : {}),
      ...(options.full
        ? { '#slot': 'slot', '#channels': 'channels', '#localTime': 'localTime' }
        : {}),
    };
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        ...(options.pendingOnly ? { FilterExpression: '#status = :pending' } : {}),
        ProjectionExpression: options.full
          ? 'PK, SK, #slot, #channels, localDate, #localTime, computedWith'
          : 'PK, SK',
        ...(Object.keys(names).length === 0 ? {} : { ExpressionAttributeNames: names }),
        ExpressionAttributeValues: {
          ':pk': keys.userProfile(sub).PK,
          ':prefix': prefix,
          ...(options.pendingOnly ? { ':pending': 'pending' } : {}),
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    out.push(...((res.Items ?? []) as ExistingEntry[]));
    startKey = res.LastEvaluatedKey;
    if (startKey === undefined) return out;
  }
  throw new ServiceUnavailableError();
}

const occurrencePrefix = (petId: string, seriesId: string, seq: number): string =>
  `${SK_PREFIX.notificationEntry}${seg(petId, 'petId')}#${seg(seriesId, 'seriesId')}#${padSeq(seq)}#`;

const sameChannels = (existing: unknown, wanted: ReadonlySet<string>): boolean => {
  const have = existing instanceof Set ? [...(existing as Set<string>)] : [];
  return have.length === wanted.size && have.every((c) => wanted.has(c));
};

const sameEntry = (existing: ExistingEntry, item: EntryItem): boolean =>
  existing.slot === item.slot &&
  existing.localDate === item.localDate &&
  existing.localTime === item.localTime &&
  existing.computedWith?.timeZone === (item.computedWith as { timeZone: string }).timeZone &&
  existing.computedWith?.sendTime === (item.computedWith as { sendTime: string }).sendTime &&
  sameChannels(existing.channels, item.channels as Set<string>);

// ---------------------------------------------------------------------------
// writeEntries, replaceEntries, cancelEntries
// ---------------------------------------------------------------------------

/** Puts the entries (overwrite): the keys are deterministic, so a replay rewrites the same items. */
export async function writeEntries(items: readonly EntryItem[]): Promise<number> {
  if (items.length === 0) return 0;
  await batchWrite(items.map((Item) => ({ PutRequest: { Item } })));
  return items.length;
}

export interface ReplaceResult {
  written: number;
  deleted: number;
  unchanged: number;
}

/**
 * Rewrites the entries of one occurrence (CL-18 "re-planning"): `items` is the complete new plan (empty when the
 * occurrence is closed or its series is not active). Pending entries that the plan no longer holds are deleted,
 * unchanged ones are left alone, the others are put. Terminal entries (sent, skipped) stay until their TTL.
 */
export async function replaceEntries(
  sub: string,
  ref: { petId: string; seriesId: string; seq: number },
  items: readonly EntryItem[],
): Promise<ReplaceResult> {
  const existing = await queryEntries(sub, occurrencePrefix(ref.petId, ref.seriesId, ref.seq), {
    pendingOnly: true,
    full: true,
  });
  const bySk = new Map(existing.map((e) => [e.SK, e]));
  const wanted = new Set(items.map((i) => i.SK));
  const requests: WriteRequest[] = [];
  let unchanged = 0;
  let written = 0;
  let deleted = 0;
  for (const e of existing) {
    if (wanted.has(e.SK)) continue;
    requests.push({ DeleteRequest: { Key: { PK: e.PK, SK: e.SK } } });
    deleted += 1;
  }
  for (const item of items) {
    const old = bySk.get(item.SK);
    if (old !== undefined && sameEntry(old, item)) {
      unchanged += 1;
      continue;
    }
    requests.push({ PutRequest: { Item: item } });
    written += 1;
  }
  await batchWrite(requests);
  logger.info('entries replaced', {
    event: 'EntriesReplaced',
    petId: ref.petId,
    seriesId: ref.seriesId,
    seq: ref.seq,
    written,
    deleted,
    unchanged,
  });
  return { written, deleted, unchanged };
}

export interface CancelScope {
  petId: string;
  /** Without a series: every entry of the pet (FR-099). */
  seriesId?: string;
  /** With a series: only this occurrence. */
  seq?: number;
  /** With a series: only the occurrences from this seq (split, CL-09). */
  fromSeq?: number;
}

/**
 * Deletes entries (Query on the prefix, BatchWrite deletes). `pendingOnly` keeps the terminal ones for their TTL
 * (done, skip, snooze); the default deletes everything (cancel, delete, pet archived: data-model 004-F, 004-G, 004-H).
 * Safe to re-run: a second call finds nothing.
 */
export async function cancelEntries(
  sub: string,
  scope: CancelScope,
  options: { pendingOnly?: boolean } = {},
): Promise<number> {
  const prefix =
    scope.seriesId === undefined
      ? `${SK_PREFIX.notificationEntry}${seg(scope.petId, 'petId')}#`
      : scope.seq === undefined
        ? `${SK_PREFIX.notificationEntry}${seg(scope.petId, 'petId')}#${seg(scope.seriesId, 'seriesId')}#`
        : occurrencePrefix(scope.petId, scope.seriesId, scope.seq);
  let found = await queryEntries(sub, prefix, {
    pendingOnly: options.pendingOnly ?? false,
    full: false,
  });
  if (scope.fromSeq !== undefined) {
    const from = scope.fromSeq;
    found = found.filter((e) => Number(e.SK.split('#')[3]) >= from);
  }
  await batchWrite(found.map((e) => ({ DeleteRequest: { Key: { PK: e.PK, SK: e.SK } } })));
  if (found.length > 0) {
    logger.info('entries cancelled', {
      event: 'EntriesCancelled',
      petId: scope.petId,
      ...(scope.seriesId === undefined ? {} : { seriesId: scope.seriesId }),
      count: found.length,
    });
  }
  return found.length;
}

// ---------------------------------------------------------------------------
// Digest entry (CL-21)
// ---------------------------------------------------------------------------

/** First Monday on or after a local date ('YYYY-MM-DD'). */
export function nextMondayOnOrAfter(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sunday .. 6 Saturday
  return shiftDate(date, { days: (8 - weekday) % 7 });
}

/**
 * The digest entry of the next Monday at the user's send time. When this Monday's slot has already passed (or is the
 * current slot), the following Monday is used (no past notification). `afterMonday` (the sender, after processing
 * the entry of a Monday) asks for the Monday after it.
 */
export function buildDigestEntry(input: {
  sub: string;
  profile: PlanningProfile;
  now: Date;
  afterMonday?: string;
}): EntryItem {
  const { sub, profile, now } = input;
  let monday = nextMondayOnOrAfter(
    input.afterMonday === undefined
      ? todayInZone(profile.timeZone, now)
      : shiftDate(input.afterMonday, { days: 1 }),
  );
  let send = computeSend(monday, profile.sendTime, profile.timeZone);
  while (send.slot <= slotFloor(now)) {
    monday = shiftDate(monday, { days: 7 });
    send = computeSend(monday, profile.sendTime, profile.timeZone);
  }
  const key = keys.digestEntry(sub, monday);
  return {
    ...key,
    ...gsi2.slot(send.slot, sub, key.SK),
    entityType: 'NotificationEntry',
    kind: 'digest',
    status: 'pending',
    channels: new Set(['email']),
    localDate: monday,
    sendAtUtc: send.sendAtUtc,
    slot: send.slot,
    computedWith: { timeZone: profile.timeZone, sendTime: profile.sendTime },
    attempts: 0,
    expiresAt: ttlFrom(send.sendAt, TTL_SECONDS.pendingEntry),
    createdAt: now.toISOString(),
    version: 1,
  };
}

/** Puts a digest entry with `attribute_not_exists(PK)`: false when it already exists (replay, next Monday). */
export async function writeDigestEntry(item: EntryItem): Promise<boolean> {
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: item,
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
    return true;
  } catch (err) {
    if (typeof err === 'object' && err !== null && 'name' in err) {
      if (err.name === 'ConditionalCheckFailedException') return false;
    }
    throw err;
  }
}

/** Deletes the pending digest entries of a user (weekly digest switched off). Safe to re-run. */
export async function cancelDigestEntries(sub: string): Promise<number> {
  const found = await queryEntries(sub, `${SK_PREFIX.notificationEntry}DIGEST#`, {
    pendingOnly: true,
    full: false,
  });
  await batchWrite(found.map((e) => ({ DeleteRequest: { Key: { PK: e.PK, SK: e.SK } } })));
  return found.length;
}

// ---------------------------------------------------------------------------
// Re-plan a user (AP-21, data-model 5.3)
// ---------------------------------------------------------------------------

export interface ReplanResult {
  /** Entries moved to their new slot. */
  moved: number;
  /** Entries whose new slot is already past: `skipped: TOO_LATE` (no instant past notification). */
  tooLate: number;
  /** Entries already planned with the current zone and send time, or re-planned by someone else meanwhile. */
  unchanged: number;
  /** Entries the time budget did not reach: the sender re-plans them lazily (5.3). */
  remaining: number;
}

export const REPLAN_BUDGET_MS = 5000;
export const REPLAN_MAX_ENTRIES = 200;

interface PendingEntry {
  SK: string;
  occurrenceId?: string;
  slot: string;
  localDate: string;
  localTime?: string;
  computedWith?: { timeZone?: string; sendTime?: string };
}

const isLeadZero = (sk: string): boolean => sk.endsWith('#L000');

/**
 * The stored dose series behind the lead-0 entries of a batch (one consistent GetItem per distinct series, only for the
 * entries that can be a dose entry). A missing or non-dose series is left out of the map.
 */
async function readDoseSeries(entries: readonly PendingEntry[]): Promise<Map<string, PlainItem>> {
  const found = new Map<string, PlainItem>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.occurrenceId === undefined || !isLeadZero(entry.SK)) continue;
    const ref = decodeOccurrenceRef(entry.occurrenceId);
    if (seen.has(ref.seriesId)) continue;
    seen.add(ref.seriesId);
    const res = await getDocClient().send(
      new GetCommand({
        TableName: mainTableName(),
        Key: keys.reminderSeries(ref.petId, ref.seriesId),
        ProjectionExpression: DOSE_SERIES_PROJECTION,
        ExpressionAttributeNames: { '#kind': 'kind' },
        ConsistentRead: true,
      }),
    );
    const item = res?.Item as PlainItem | undefined;
    if (item?.kind === 'dose') found.set(ref.seriesId, item);
  }
  return found;
}

function doseSendFor(
  sub: string,
  series: ReadonlyMap<string, PlainItem>,
  entry: PendingEntry,
  profile: PlanningProfile,
): DoseSend | null {
  if (entry.occurrenceId === undefined || !isLeadZero(entry.SK)) return null;
  const ref = decodeOccurrenceRef(entry.occurrenceId);
  const stored = series.get(ref.seriesId);
  return stored === undefined ? null : doseSendOf(sub, stored, ref.seq, profile);
}

/**
 * Recomputes `sendAtUtc` and `slot` of every pending entry of the user from `localDate` and `localTime` alone, with
 * the profile's current zone and send time (CL-18 "re-planning"; the profile is already committed). Nearest new send
 * time first, within a time budget. Each write is guarded by `#status = :pending AND #slot = :slot` (F-08): an
 * entry that the sender or another re-plan moved meanwhile is left alone. Safe to re-run.
 */
export async function replanUser(
  sub: string,
  now: Date = new Date(),
  options: { budgetMs?: number; maxEntries?: number } = {},
): Promise<ReplanResult> {
  const started = Date.now();
  const budgetMs = options.budgetMs ?? REPLAN_BUDGET_MS;
  const profile = await readPlanningProfile(sub);
  const found: PendingEntry[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
        FilterExpression: '#status = :pending',
        ProjectionExpression: 'SK, occurrenceId, #slot, localDate, #localTime, computedWith',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#slot': 'slot',
          '#localTime': 'localTime',
        },
        ExpressionAttributeValues: {
          ':pk': keys.userProfile(sub).PK,
          ':prefix': SK_PREFIX.notificationEntry,
          ':pending': 'pending',
        },
        ConsistentRead: true,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    found.push(...((res.Items ?? []) as PendingEntry[]));
    startKey = res.LastEvaluatedKey;
    if (startKey === undefined || found.length >= (options.maxEntries ?? REPLAN_MAX_ENTRIES)) break;
  }

  const batch = found.slice(0, options.maxEntries ?? REPLAN_MAX_ENTRIES);
  const doseSeries = await readDoseSeries(batch);
  const planned = batch
    .map((entry) => ({
      entry,
      send:
        doseSendFor(sub, doseSeries, entry, profile) ??
        computeSend(entry.localDate, entry.localTime ?? profile.sendTime, profile.timeZone),
    }))
    .sort((a, b) => a.send.sendAt.getTime() - b.send.sendAt.getTime());

  const result: ReplanResult = { moved: 0, tooLate: 0, unchanged: 0, remaining: 0 };
  const currentSlot = slotFloor(now);
  const nowIso = now.toISOString();
  for (const [index, { entry, send }] of planned.entries()) {
    if (Date.now() - started > budgetMs) {
      result.remaining = planned.length - index;
      break;
    }
    if (
      entry.computedWith?.timeZone === profile.timeZone &&
      entry.computedWith.sendTime === profile.sendTime &&
      entry.slot === send.slot
    ) {
      result.unchanged += 1;
      continue;
    }
    const guard = {
      ConditionExpression: '#status = :pending AND #slot = :slot',
      ExpressionAttributeNames: { '#status': 'status', '#slot': 'slot' },
    };
    try {
      if (send.slot <= currentSlot) {
        await getDocClient().send(
          new UpdateCommand({
            TableName: mainTableName(),
            Key: { PK: keys.userProfile(sub).PK, SK: entry.SK },
            UpdateExpression:
              'SET #status = :skipped, #reason = :reason, sentAt = :now, expiresAt = :ttl REMOVE GSI2PK, GSI2SK, retrySlot',
            ...guard,
            ExpressionAttributeNames: { ...guard.ExpressionAttributeNames, '#reason': 'reason' },
            ExpressionAttributeValues: {
              ':pending': 'pending',
              ':slot': entry.slot,
              ':skipped': 'skipped',
              ':reason': 'TOO_LATE',
              ':now': nowIso,
              ':ttl': ttlFrom(now, TTL_SECONDS.sentEntry),
            },
          }),
        );
        result.tooLate += 1;
      } else {
        const index2 = gsi2.slot(send.slot, sub, entry.SK);
        await getDocClient().send(
          new UpdateCommand({
            TableName: mainTableName(),
            Key: { PK: keys.userProfile(sub).PK, SK: entry.SK },
            UpdateExpression:
              'SET sendAtUtc = :sendAt, #slot = :newSlot, GSI2PK = :g2pk, GSI2SK = :g2sk, computedWith = :cw, expiresAt = :ttl REMOVE retrySlot',
            ...guard,
            ExpressionAttributeValues: {
              ':pending': 'pending',
              ':slot': entry.slot,
              ':sendAt': send.sendAtUtc,
              ':newSlot': send.slot,
              ':g2pk': index2.GSI2PK,
              ':g2sk': index2.GSI2SK,
              ':cw': { timeZone: profile.timeZone, sendTime: profile.sendTime },
              ':ttl': ttlFrom(send.sendAt, TTL_SECONDS.pendingEntry),
            },
          }),
        );
        result.moved += 1;
      }
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'name' in err) {
        if (err.name === 'ConditionalCheckFailedException') {
          result.unchanged += 1; // already processed or re-planned by someone else
          continue;
        }
      }
      throw err;
    }
  }
  logger.info('entries re-planned', { event: 'EntriesReplanned', ...result });
  return result;
}
