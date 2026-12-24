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
          [ATTR.TTL]: ttlFrom(createdAt, TTL_SECONDS.notification),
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
