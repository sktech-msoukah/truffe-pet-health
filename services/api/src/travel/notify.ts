// Trip result change: the notification, its email entry and the shared "re-evaluate one trip" step (spec 010 CL-16,
// CL-17, CL-18; plan D4; data-model 010 section 2.5, T002 F-02, F-03) [US-054] [FR-164] [FR-169] [NFR-034].
// `buildNotify` gives `storeEvaluation` the writes of items 3 onward of the store transaction:
//   Put `NOTIF#` (type `trip_result_changed`, params = codes only) + Update `COUNTERS` (the 004 item builders), and, when the
//   owner's 004 email preference is on, Put `NE#TRIPCHG#<tripId>#<notificationId>` (String Set `channels`, 004 attributes).
// The notification id is `notificationIdAt(evaluatedAt, 'trip#<tripId>#<resultHash>')`; no notification when the overall
// is unchanged, when the trip is past, or when the trip has no previous result.
// `reevaluateTrip` is the one unit used by the stream handler and the fan-out: evaluate, then store with `notify`.
// Logs: ids and codes only (never a pet or trip name).
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import type { Overall } from '@truffe-pet-health/shared/api/travel';
import {
  ATTR,
  gsi2,
  keys,
  nextSlotAfter,
  notificationIdAt,
  slotToDate,
  TTL_SECONDS,
  ttlFrom,
} from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/time/zone';
import { DateTime } from 'luxon';
import { buildNotificationItems } from '../notifications/write.ts';
import { DEFAULT_SEND_TIME } from '../notifications/materialise.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { DEFAULT_TIME_ZONE } from '../platform/owner-context.ts';
import { evaluateTrip } from './evaluate.ts';
import type { ResultCore, StoredItem } from './hash.ts';
import { getLatestResult, type ResultItem, type TripItem } from './repository.ts';
import {
  fieldsOf,
  lastDayOf,
  storeEvaluation,
  type NotifyItems,
  type StoreEvaluationInput,
  type TransactItem,
} from './write.ts';

export const TRIP_CHANGE_TYPE = 'trip_result_changed';
export const TRIP_CHANGE_TITLE_KEY = 'notifications.tripResultChanged.title';
export const TRIP_CHANGE_KIND = 'trip_change';

export type ReevaluateTrigger = 'pet_change' | 'rules_published';

/** What the owner's profile says about planning and email (read strongly consistent, never cached). */
export interface NotifyProfile {
  timeZone: string;
  sendTime: string;
  /** `notify.emailReminders !== false` (the 004 sender rule). */
  emailReminders: boolean;
}

const isZone = (v: unknown): v is string => {
  if (typeof v !== 'string' || v === '') return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
};

export async function readNotifyProfile(sub: string): Promise<NotifyProfile> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userProfile(sub),
      ProjectionExpression: '#tz, #notify',
      ExpressionAttributeNames: { '#tz': 'timeZone', '#notify': 'notify' },
      ConsistentRead: true,
    }),
  );
  const item = out.Item as
    { timeZone?: unknown; notify?: { sendTime?: unknown; emailReminders?: unknown } } | undefined;
  const sendTime = item?.notify?.sendTime;
  return {
    timeZone: isZone(item?.timeZone) ? item.timeZone : DEFAULT_TIME_ZONE,
    sendTime:
      typeof sendTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)
        ? sendTime
        : DEFAULT_SEND_TIME,
    emailReminders: item?.notify?.emailReminders !== false,
  };
}

// ---------------------------------------------------------------------------
// The reason of a change (CL-16): the first item whose status changed, pet order then item order
// ---------------------------------------------------------------------------

export interface ChangeReason {
  reasonItem?: string;
  reasonKey?: string;
}

interface ResultLike {
  reason?: unknown;
  tripItems?: StoredItem[];
  pets?: { petId: string; items: StoredItem[] }[];
}

export function changeReason(previous: ResultLike | undefined, next: ResultCore): ChangeReason {
  if (previous === undefined) return {};
  for (const pet of next.pets) {
    const before = previous.pets?.find((p) => p.petId === pet.petId);
    for (const item of pet.items) {
      const was = before?.items.find((i) => i.item === item.item);
      if (was?.status !== item.status) return { reasonItem: item.item, reasonKey: item.reasonKey };
    }
  }
  for (const item of next.tripItems) {
    const was = previous.tripItems?.find((i) => i.item === item.item);
    if (was?.status !== item.status) return { reasonItem: item.item, reasonKey: item.reasonKey };
  }
  if (next.reason === 'rules_unavailable') return { reasonKey: 'rules_unavailable' };
  return {};
}

// ---------------------------------------------------------------------------
// Notification writes
// ---------------------------------------------------------------------------

export interface BuildNotifyArgs {
  sub: string;
  tripId: string;
  destination: string;
  core: ResultCore;
  resultHash: string;
  /** The evaluation instant (the id of the notification and its `at`). */
  evaluatedAt: Date;
  /** The previous stored result (AP-79 `Limit 1`), for the reason; ignored when it is not the trip's `latest`. */
  previous?: ResultItem | undefined;
  profile: NotifyProfile;
  /** The instant used to decide that a trip is past. */
  now: Date;
}

/** The `notify` callback of `storeEvaluation` (CL-16). Pure apart from the table name. */
export function buildNotify(args: BuildNotifyArgs): NonNullable<StoreEvaluationInput['notify']> {
  const { sub, tripId, core, resultHash, profile } = args;
  const at = args.evaluatedAt.toISOString();
  const notificationId = notificationIdAt(at, `trip#${tripId}#${resultHash}`);
  return (trip: TripItem, createdAt: Date): NotifyItems | undefined => {
    const latest = trip.latest as { overall?: Overall; resultHash?: string } | undefined;
    const from = latest?.overall;
    if (from === undefined || from === core.overall) return undefined;
    if (lastDayOf(fieldsOf(trip)) < todayInZone(profile.timeZone, args.now)) return undefined;

    const reason =
      args.previous !== undefined && args.previous.resultHash === latest?.resultHash
        ? changeReason(args.previous, core)
        : {};
    const params: Record<string, string> = {
      tripId,
      destination: String(trip.destination),
      from,
      to: core.overall,
      ...(reason.reasonItem === undefined ? {} : { reasonItem: reason.reasonItem }),
      ...(reason.reasonKey === undefined ? {} : { reasonKey: reason.reasonKey }),
    };
    const [notification, counters] = buildNotificationItems(
      {
        sub,
        type: TRIP_CHANGE_TYPE,
        at,
        dedupeKey: `trip#${tripId}#${resultHash}`,
        titleKey: TRIP_CHANGE_TITLE_KEY,
        params,
        link: `/app/trips/${tripId}`,
      },
      notificationId,
      createdAt,
    ) as unknown as [TransactItem, TransactItem];
    if (!profile.emailReminders) return { notification, counters };

    const slot = nextSlotAfter(createdAt);
    const sendAt = slotToDate(slot);
    const local = DateTime.fromJSDate(sendAt, { zone: profile.timeZone });
    const key = keys.tripChangeEntry(sub, tripId, notificationId);
    const entry = {
      Put: {
        TableName: mainTableName(),
        Item: {
          ...key,
          ...gsi2.slot(slot, sub, key.SK),
          [ATTR.ENTITY_TYPE]: 'NotificationEntry',
          kind: TRIP_CHANGE_KIND,
          status: 'pending',
          channels: new Set(['email']),
          tripId,
          params,
          localDate: local.toFormat('yyyy-MM-dd'),
          localTime: local.toFormat('HH:mm'),
          sendAtUtc: sendAt.toISOString(),
          slot,
          computedWith: { timeZone: profile.timeZone, sendTime: profile.sendTime },
          attempts: 0,
          expiresAt: ttlFrom(sendAt, TTL_SECONDS.pendingEntry),
          createdAt: createdAt.toISOString(),
          version: 1,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    };
    return { notification, counters, entry };
  };
}

// ---------------------------------------------------------------------------
// Re-evaluate one trip (stream and fan-out)
// ---------------------------------------------------------------------------

export interface ReevaluateDeps {
  now: () => Date;
  evaluate: typeof evaluateTrip;
  store: typeof storeEvaluation;
  readProfile: (sub: string) => Promise<NotifyProfile>;
  readLatestResult: (sub: string, tripId: string) => Promise<ResultItem | undefined>;
}

const defaultDeps = (): ReevaluateDeps => ({
  now: () => new Date(),
  evaluate: evaluateTrip,
  store: storeEvaluation,
  readProfile: readNotifyProfile,
  readLatestResult: getLatestResult,
});

let deps: ReevaluateDeps = defaultDeps();

/** Test hook: replaces the clock and the readers; call without an argument to restore the real ones. */
export const setReevaluateDeps = (over?: Partial<ReevaluateDeps>): void => {
  deps = { ...defaultDeps(), ...over };
};

export type ReevaluateOutcome =
  | { status: 'stored'; notified: boolean }
  | {
      status: 'unchanged' | 'past' | 'pet_unavailable' | 'invalid' | 'gone' | 'closed' | 'conflict';
    };

/** Evaluates a stored trip and stores the result with the change notification (trigger `pet_change` or `rules_published`). */
export async function reevaluateTrip(
  trip: TripItem,
  trigger: ReevaluateTrigger,
): Promise<ReevaluateOutcome> {
  const sub = String(trip.ownerId);
  const tripId = String(trip.tripId);
  // I-4: the owner attribute must match the partition the trip is stored in; otherwise act on nothing.
  if (trip.PK !== `USER#${sub}`) {
    logger.error('TripOwnerMismatch', { event: 'TripOwnerMismatch', tripId });
    return { status: 'invalid' };
  }
  const now = deps.now();
  const profile = await deps.readProfile(sub);
  const fields = fieldsOf(trip);
  if (lastDayOf(fields) < todayInZone(profile.timeZone, now)) return { status: 'past' };

  const evaluated = await deps.evaluate({
    sub,
    petIds: fields.petIds,
    profileZone: profile.timeZone,
    trip: {
      origin: fields.origin,
      destination: fields.destination,
      directFromOrigin: fields.directFromOrigin,
      entryDate: fields.entryDate,
      entryTime: fields.entryTime,
      returnDate: fields.returnDate,
    },
  });
  if (evaluated.status === 'invalid') {
    logger.info('TripReevaluationSkipped', {
      event: 'TripReevaluationSkipped',
      tripId,
      code: evaluated.code,
    });
    return { status: 'invalid' };
  }
  if (evaluated.status !== 'ok') return { status: 'pet_unavailable' };
  const { core, resultHash, entryPoint } = evaluated.evaluation;

  const latest = trip.latest as { overall?: Overall; resultHash?: string } | undefined;
  if (latest?.resultHash === resultHash) return { status: 'unchanged' };

  const overallChanged = latest?.overall !== undefined && latest.overall !== core.overall;
  const previous = overallChanged ? await deps.readLatestResult(sub, tripId) : undefined;
  const notify = buildNotify({
    sub,
    tripId,
    destination: fields.destination,
    core,
    resultHash,
    evaluatedAt: now,
    previous,
    profile,
    now,
  });
  const out = await deps.store({
    sub,
    trip,
    core,
    resultHash,
    entry: { zone: entryPoint.zone, at: entryPoint.at },
    trigger,
    now,
    notify,
  });
  logger.info('TripReevaluated', {
    event: 'TripReevaluated',
    tripId,
    trigger,
    outcome: out.status,
    overall: core.overall,
    ...(out.status === 'stored' ? { notified: out.notified } : {}),
  });
  return out.status === 'stored'
    ? { status: 'stored', notified: out.notified }
    : { status: out.status };
}
