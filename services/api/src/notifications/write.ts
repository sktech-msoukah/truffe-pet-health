// The single notification writer (plan D12) [FR-100] [FR-099] [FR-105] [NFR-006].
// One `TransactWriteItems` of two items: the `NOTIF` put (deterministic id, `attribute_not_exists(PK)`) and the
// `COUNTERS` update (`ADD unreadNotifications 1`). data-model.md 2.5 and 2.6 (T002, F-03, F-04, F-14):
//  - `at` comes from stored or event data, never from the clock at write time, so a retry rewrites the same key;
//  - a failed `NOTIF` condition means "already written": success, and the counter is not touched;
//  - the counter condition `notificationsReadBefore < createdAt` keeps the counter in step with "mark all read":
//    when only that condition fails, one retry with `createdAt = max(now, notificationsReadBefore + 1 ms)`;
//  - reminder notifications carry a top-level `petId` (the pet purge deletes them).
// Condition failures are read through `platform/ddb-errors.ts`. Nothing about the content is logged.
import {
  notificationIdAt,
  ATTR,
  keys,
  TTL_SECONDS,
  ttlFrom,
} from '@truffe-pet-health/shared/model/keys';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { mainTableName } from '../platform/ddb.ts';
import { transact } from '../pets/common.ts';

export type NotificationParams = Record<string, string | number | boolean>;

export interface NotificationInput {
  sub: string;
  /** CL-17 type (`reminder`, `export_ready`, `security_*`, ...). */
  type: string;
  /** Persisted or event instant (ISO): the slot for a reminder, `readyAt` for an export, the captured event time. */
  at: string;
  /** `<entrySK>#<slot>`, `export#<exportId>` or `security#<action>#<eventId>`. */
  dedupeKey: string;
  titleKey: string;
  params: NotificationParams;
  /** In-app path (`/app/...`). */
  link?: string;
  /** Reminder types only (F-14). */
  petId?: string;
  /** Clock override (tests). */
  now?: Date;
}

export interface WriteNotificationResult {
  notificationId: string;
  /** False when the notification already existed (a retry). */
  created: boolean;
}

const READ_BEFORE = 'notificationsReadBefore';

/** 011 CL-30: `document_rejected` keeps the file title for 30 days; every other type keeps 13 months. */
const notificationTtlSeconds = (type: string): number =>
  type === 'document_rejected'
    ? TTL_SECONDS.notificationDocumentRejected
    : TTL_SECONDS.notification;

const buildItems = (input: NotificationInput, notificationId: string, createdAt: Date) => {
  const table = mainTableName();
  const createdIso = createdAt.toISOString();
  return [
    {
      Put: {
        TableName: table,
        Item: {
          ...keys.notification(input.sub, notificationId),
          [ATTR.ENTITY_TYPE]: 'Notification',
          type: input.type,
          channel: 'inapp',
          read: false,
          ...(input.petId === undefined ? {} : { petId: input.petId }),
          titleKey: input.titleKey,
          params: input.params,
          ...(input.link === undefined ? {} : { link: input.link }),
          [ATTR.CREATED_AT]: createdIso,
          [ATTR.TTL]: ttlFrom(createdAt, notificationTtlSeconds(input.type)),
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    },
    {
      Update: {
        TableName: table,
        Key: keys.userCounters(input.sub),
        UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #un :one',
        ConditionExpression: 'attribute_not_exists(#rb) OR #rb < :createdAt',
        ExpressionAttributeNames: {
          '#et': ATTR.ENTITY_TYPE,
          '#un': 'unreadNotifications',
          '#rb': READ_BEFORE,
        },
        ExpressionAttributeValues: { ':et': 'UserCounters', ':one': 1, ':createdAt': createdIso },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
      },
    },
  ];
};

const isCancelled = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'name' in error &&
  error.name === 'TransactionCanceledException';

/** Writes one in-app notification and counts it as unread; idempotent on `(at, dedupeKey)`. */
export async function writeNotification(
  input: NotificationInput,
): Promise<WriteNotificationResult> {
  const notificationId = notificationIdAt(input.at, input.dedupeKey);
  let createdAt = input.now ?? new Date();
  for (let attempt = 1; ; attempt += 1) {
    try {
      await transact(buildItems(input, notificationId, createdAt));
      return { notificationId, created: true };
    } catch (error) {
      if (!isCancelled(error)) throw error;
      const [notif, counters] = cancellationReasons(error);
      // The first commit already created and counted it (F-03).
      if (notif?.code === 'ConditionalCheckFailed') return { notificationId, created: false };
      if (counters?.code === 'ConditionalCheckFailed' && attempt === 1) {
        // "Mark all read" committed with a later instant than this createdAt (F-04): move createdAt after it.
        const readBefore = counters.item?.[READ_BEFORE];
        const floor = typeof readBefore === 'string' ? Date.parse(readBefore) + 1 : Number.NaN;
        createdAt = new Date(
          Math.max(createdAt.getTime(), Number.isFinite(floor) ? floor : createdAt.getTime() + 1),
        );
        continue;
      }
      throw error;
    }
  }
}

/** Puts per transaction (one slot is kept for the `COUNTERS` update): data-model section 4, ≤ 99 + 1. */
export const GROUPED_PUTS_MAX = 99;

/**
 * Writes the in-app notifications of one user group in **one** `TransactWriteItems` (T002, F-09): ≤ 99 `NOTIF`
 * puts (each `attribute_not_exists(PK)`) and one `COUNTERS ADD unreadNotifications :n`, that is `2n + 2` WCU instead
 * of `4n`. When the transaction is cancelled because some `NOTIF` already exists (a retried group), it falls back to
 * one `writeNotification` per entry (the existing ones are no-ops). Inputs with the same id are written once.
 * Every input must belong to `sub`.
 */
export async function writeNotifications(
  sub: string,
  inputs: readonly NotificationInput[],
): Promise<WriteNotificationResult[]> {
  const unique = new Map<string, NotificationInput>();
  for (const input of inputs) {
    if (input.sub !== sub) throw new Error('writeNotifications: input of another user');
    const id = notificationIdAt(input.at, input.dedupeKey);
    if (!unique.has(id)) unique.set(id, input);
  }
  const all = [...unique.entries()];
  if (all.length === 0) return [];
  const results: WriteNotificationResult[] = [];
  for (let i = 0; i < all.length; i += GROUPED_PUTS_MAX) {
    results.push(...(await writeChunk(sub, all.slice(i, i + GROUPED_PUTS_MAX))));
  }
  return results;
}

async function writeChunk(
  sub: string,
  chunk: readonly (readonly [string, NotificationInput])[],
): Promise<WriteNotificationResult[]> {
  const [[, first]] = chunk as [readonly [string, NotificationInput]];
  if (chunk.length === 1) return [await writeNotification(first)];
  const table = mainTableName();
  let createdAt = first.now ?? new Date();
  for (let attempt = 1; ; attempt += 1) {
    const createdIso = createdAt.toISOString();
    const puts = chunk.map(([id, input]) => buildItems(input, id, createdAt)[0]!);
    const counter = {
      Update: {
        TableName: table,
        Key: keys.userCounters(sub),
        UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #un :n',
        ConditionExpression: 'attribute_not_exists(#rb) OR #rb < :createdAt',
        ExpressionAttributeNames: {
          '#et': ATTR.ENTITY_TYPE,
          '#un': 'unreadNotifications',
          '#rb': READ_BEFORE,
        },
        ExpressionAttributeValues: {
          ':et': 'UserCounters',
          ':n': chunk.length,
          ':createdAt': createdIso,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
      },
    };
    try {
      await transact([...puts, counter]);
      return chunk.map(([notificationId]) => ({ notificationId, created: true }));
    } catch (error) {
      if (!isCancelled(error)) throw error;
      const reasons = cancellationReasons(error);
      const counters = reasons[chunk.length];
      const someExists = reasons
        .slice(0, chunk.length)
        .some((r) => r.code === 'ConditionalCheckFailed');
      if (someExists) {
        // A retried group: the first commit counted the existing ones, so go one by one.
        const out: WriteNotificationResult[] = [];
        for (const [, input] of chunk) out.push(await writeNotification(input));
        return out;
      }
      if (counters?.code === 'ConditionalCheckFailed' && attempt === 1) {
        const readBefore = counters.item?.[READ_BEFORE];
        const floor = typeof readBefore === 'string' ? Date.parse(readBefore) + 1 : Number.NaN;
        createdAt = new Date(
          Math.max(createdAt.getTime(), Number.isFinite(floor) ? floor : createdAt.getTime() + 1),
        );
        continue;
      }
      throw error;
    }
  }
}

/**
 * The two items of one notification (the `NOTIF` put and the `COUNTERS` update), for a caller that writes them inside
 * its own transaction (010 `trip_result_changed`, data-model 010 section 3). Same shape and conditions as `writeNotification`.
 */
export const buildNotificationItems = (
  input: NotificationInput,
  notificationId: string,
  createdAt: Date,
): ReturnType<typeof buildItems> => buildItems(input, notificationId, createdAt);
