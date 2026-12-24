// Notification centre routes (CL-17) [US-036] [FR-100]: list, unread count, mark read.
// data-model.md AP-23 / 004-J, 2.6 and T002 F-04:
//  - list: `Query PK=USER#<sub>, begins_with(SK, 'NOTIF#')` newest first, signed cursor; an item is displayed read when
//    `read` is true OR `createdAt <= COUNTERS.notificationsReadBefore` (O(1) "mark all");
//  - unread count: `COUNTERS.unreadNotifications` clamped at 0; a complete list (no cursor in, none out) self-corrects it;
//  - mark read: ids (<= 50, one transaction each) or all (one `COUNTERS` write setting `notificationsReadBefore`);
//  - the 002 type `export-ready` is read as `export_ready`. No Scan. Nothing about the content is logged.
import { BatchGetCommand, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ListNotificationsQuerySchema,
  MarkReadInputSchema,
  NotificationPageSchema,
  UnreadCountSchema,
  type ListNotificationsQuery,
  type MarkReadInput,
} from '@truffe-pet-health/shared/api/notifications';
import { ATTR, isExpired, keys, pk } from '@truffe-pet-health/shared/model/keys';
import { REMINDER_FIELD_LIMITS } from '@truffe-pet-health/shared/reminders/limits';
import { decodeCursor, encodeCursor } from '../platform/cursor.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { InvalidCursorError } from '../platform/errors.ts';
import { json, parseResponseBody } from '../platform/http.ts';
import { route } from '../platform/middleware/index.ts';
import { REMINDER_WRITE_RATE_LIMIT } from '../reminders/rate-limits.ts';
import { isConditionFailed, isTransactionCanceled, transact } from '../pets/common.ts';

type Item = Record<string, unknown>;

const NOTIF_PREFIX = 'NOTIF#';
const READ_BEFORE = 'notificationsReadBefore';
const UNREAD = 'unreadNotifications';
const LEGACY_EXPORT_TYPE = 'export-ready';
const BATCH_GET_ATTEMPTS = 3;

const listSignature = (sub: string): string => `notifications.list:${sub}`;

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** Clamps the raw counter at 0 (a missing, negative or non-numeric value reads as 0). */
const clampCount = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;

/** "Mark all" watermark of the user's counters, when present. */
const readBeforeOf = (counters: Item | undefined): string | undefined =>
  asString(counters?.[READ_BEFORE]);

/** Displayed read state: the item flag, or a `createdAt` at or before the watermark (ISO strings of equal format). */
const isDisplayedRead = (item: Item, readBefore: string | undefined): boolean => {
  if (item.read === true) return true;
  const createdAt = asString(item[ATTR.CREATED_AT]);
  return readBefore !== undefined && createdAt !== undefined && createdAt <= readBefore;
};

/** CL-17 type of a stored item (002 wrote `export-ready`). */
export const centreType = (stored: unknown): string => {
  const type = asString(stored) ?? '';
  return type === LEGACY_EXPORT_TYPE ? 'export_ready' : type;
};

const ttlOf = (item: Item): number | undefined => {
  const ttl = item[ATTR.TTL];
  return typeof ttl === 'number' ? ttl : undefined;
};

const notificationIdOf = (item: Item): string => String(item.SK).slice(NOTIF_PREFIX.length);

const toView = (item: Item, readBefore: string | undefined) => {
  const link = asString(item.link);
  return {
    notificationId: notificationIdOf(item),
    type: centreType(item.type),
    titleKey: asString(item.titleKey) ?? '',
    params: (item.params ?? {}) as Record<string, string | number | boolean>,
    ...(link === undefined ? {} : { link }),
    read: isDisplayedRead(item, readBefore),
    createdAt: asString(item[ATTR.CREATED_AT]) ?? '',
  };
};

const readCounters = async (sub: string): Promise<Item | undefined> => {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userCounters(sub),
      ProjectionExpression: '#u, #rb',
      ExpressionAttributeNames: { '#u': UNREAD, '#rb': READ_BEFORE },
      ConsistentRead: true,
    }),
  );
  return out.Item;
};

/** Self-heal (F-04b): a complete list sets the counter to the unread it actually shows; a lost race is ignored. */
const healCounter = async (sub: string, seen: unknown, actual: number): Promise<boolean> => {
  const seenNumber = typeof seen === 'number' ? seen : undefined;

  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.userCounters(sub),
        UpdateExpression: 'SET #u = :actual, #et = if_not_exists(#et, :et)',
        ConditionExpression: seenNumber === undefined ? 'attribute_not_exists(#u)' : '#u = :seen',
        ExpressionAttributeNames: { '#u': UNREAD, '#et': ATTR.ENTITY_TYPE },
        ExpressionAttributeValues: {
          ':actual': actual,
          ':et': 'UserCounters',
          ...(seenNumber === undefined ? {} : { ':seen': seenNumber }),
        },
      }),
    );
    return true;
  } catch (error) {
    if (isConditionFailed(error)) return false;
    throw error;
  }
};

const startKeyOf = async (sub: string, cursor: string): Promise<Item> => {
  const k = await decodeCursor(cursor, { q: listSignature(sub), partitionKey: pk.user(sub) });
  const sk = asString(k.SK);
  if (!sk?.startsWith(NOTIF_PREFIX)) throw new InvalidCursorError();
  return { PK: pk.user(sub), SK: sk };
};

/** GET /v1/notifications (AP-23). */
export const listNotifications = route<undefined, ListNotificationsQuery>(
  { schemas: { query: ListNotificationsQuerySchema } },
  async ({ auth, query, correlationId }) => {
    const sub = auth.sub;
    const limit = query.limit ?? REMINDER_FIELD_LIMITS.notificationsPageDefault;
    const exclusiveStartKey =
      query.cursor === undefined ? undefined : await startKeyOf(sub, query.cursor);
    const [counters, page] = await Promise.all([
      readCounters(sub),
      getDocClient().send(
        new QueryCommand({
          TableName: mainTableName(),
          KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
          ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
          ExpressionAttributeValues: { ':pk': pk.user(sub), ':prefix': NOTIF_PREFIX },
          ScanIndexForward: false,
          Limit: limit,
          ...(exclusiveStartKey === undefined ? {} : { ExclusiveStartKey: exclusiveStartKey }),
        }),
      ),
    ]);

    const readBefore = readBeforeOf(counters);
    const now = new Date();
    const live = (page.Items ?? []).filter(
      (item) =>
        typeof item.SK === 'string' &&
        item.SK.startsWith(NOTIF_PREFIX) &&
        !isExpired(ttlOf(item), now),
    );
    const items = live.map((item) => toView(item, readBefore));
    const last = page.LastEvaluatedKey;
    const lastSk = asString(last?.SK);
    const nextCursor =
      lastSk === undefined
        ? undefined
        : await encodeCursor({ q: listSignature(sub), k: { PK: pk.user(sub), SK: lastSk } });

    let unread = clampCount(counters?.[UNREAD]);
    if (query.cursor === undefined && nextCursor === undefined) {
      // The whole list was seen: the counter must equal its unread items.
      const actual = items.filter((item) => !item.read).length;
      const raw = counters?.[UNREAD];
      if (raw !== actual && !(raw === undefined && actual === 0)) {
        if (await healCounter(sub, raw, actual)) unread = actual;
      }
    }

    return json(
      200,
      parseResponseBody(NotificationPageSchema, {
        items,
        ...(nextCursor === undefined ? {} : { nextCursor }),
        unread,
      }),
      { correlationId },
    );
  },
);

/** GET /v1/notifications/unread-count. */
export const getUnreadCount = route({}, async ({ auth, correlationId }) => {
  const counters = await readCounters(auth.sub);
  return json(
    200,
    parseResponseBody(UnreadCountSchema, { unread: clampCount(counters?.[UNREAD]) }),
    { correlationId },
  );
});

const loadForMarking = async (
  sub: string,
  ids: readonly string[],
): Promise<{ counters: Item | undefined; found: Item[] }> => {
  const table = mainTableName();
  let pending: Record<string, unknown>[] = ids.map((id) => ({ ...keys.notification(sub, id) }));
  const found: Item[] = [];
  const countersPromise = readCounters(sub);
  for (let attempt = 0; attempt < BATCH_GET_ATTEMPTS && pending.length > 0; attempt += 1) {
    const out = await getDocClient().send(
      new BatchGetCommand({
        RequestItems: {
          [table]: {
            Keys: pending,
            ConsistentRead: true,
            ProjectionExpression: 'PK, SK, #r, #ca, #ttl',
            ExpressionAttributeNames: { '#r': 'read', '#ca': ATTR.CREATED_AT, '#ttl': ATTR.TTL },
          },
        },
      }),
    );
    found.push(...(out.Responses?.[table] ?? []));
    pending = out.UnprocessedKeys?.[table]?.Keys ?? [];
  }
  return { counters: await countersPromise, found };
};

/** Plain flag update for an item the counter does not (or no longer) owns; a vanished item is ignored. */
const flagRead = async (sub: string, id: string): Promise<void> => {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.notification(sub, id),
        UpdateExpression: 'SET #r = :true',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: { '#r': 'read' },
        ExpressionAttributeValues: { ':true': true },
      }),
    );
  } catch (error) {
    if (!isConditionFailed(error)) throw error;
  }
};

/** One unread item: flag + `ADD -1` in one transaction (2.6); falls back to the flag alone when the counter disowns it. */
const markOne = async (sub: string, id: string, createdAt: string): Promise<void> => {
  const table = mainTableName();
  try {
    await transact([
      {
        Update: {
          TableName: table,
          Key: keys.notification(sub, id),
          UpdateExpression: 'SET #r = :true',
          ConditionExpression: 'attribute_exists(PK) AND #r = :false',
          ExpressionAttributeNames: { '#r': 'read' },
          ExpressionAttributeValues: { ':true': true, ':false': false },
        },
      },
      {
        Update: {
          TableName: table,
          Key: keys.userCounters(sub),
          UpdateExpression: 'ADD #u :minus SET #et = if_not_exists(#et, :et)',
          ConditionExpression: '#u > :zero AND (attribute_not_exists(#rb) OR #rb < :createdAt)',
          ExpressionAttributeNames: { '#u': UNREAD, '#rb': READ_BEFORE, '#et': ATTR.ENTITY_TYPE },
          ExpressionAttributeValues: {
            ':minus': -1,
            ':zero': 0,
            ':createdAt': createdAt,
            ':et': 'UserCounters',
          },
        },
      },
    ]);
  } catch (error) {
    if (!isTransactionCanceled(error)) throw error;
    const [notif, counters] = cancellationReasons(error);
    // Already read (or gone): nothing to do.
    if (notif?.code === 'ConditionalCheckFailed') return;
    // The counter does not count it (a "mark all" is later, or the counter drifted to 0): flag only.
    if (counters?.code === 'ConditionalCheckFailed') return flagRead(sub, id);
    throw error;
  }
};

const markIds = async (sub: string, ids: readonly string[]): Promise<void> => {
  const { counters, found } = await loadForMarking(sub, ids);
  const readBefore = readBeforeOf(counters);
  const now = new Date();
  const byId = new Map(found.map((item) => [notificationIdOf(item), item]));
  // Sequential: every transaction writes the same `COUNTERS` item.
  for (const id of ids) {
    const item = byId.get(id);
    if (item === undefined) continue; // unknown ids are ignored
    if (isExpired(ttlOf(item), now)) continue;
    if (isDisplayedRead(item, readBefore)) continue;
    const createdAt = asString(item[ATTR.CREATED_AT]);
    if (createdAt === undefined) {
      await flagRead(sub, id);
      continue;
    }
    await markOne(sub, id, createdAt);
  }
};

/** "Mark all read": one write, `notificationsReadBefore = now` and the counter at 0. A later watermark is kept. */
const markAll = async (sub: string): Promise<void> => {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.userCounters(sub),
        UpdateExpression: 'SET #u = :zero, #rb = :now, #et = if_not_exists(#et, :et)',
        ConditionExpression: 'attribute_not_exists(#rb) OR #rb < :now',
        ExpressionAttributeNames: { '#u': UNREAD, '#rb': READ_BEFORE, '#et': ATTR.ENTITY_TYPE },
        ExpressionAttributeValues: {
          ':zero': 0,
          ':now': new Date().toISOString(),
          ':et': 'UserCounters',
        },
      }),
    );
  } catch (error) {
    // A concurrent "mark all" holds an equal or later instant: the effect is the same.
    if (!isConditionFailed(error)) throw error;
  }
};

/** POST /v1/notifications/read. */
export const markNotificationsRead = route<undefined, undefined, MarkReadInput>(
  { schemas: { body: MarkReadInputSchema }, rateLimit: [REMINDER_WRITE_RATE_LIMIT] },
  async ({ auth, body, correlationId }) => {
    const sub = auth.sub;
    if ('all' in body) await markAll(sub);
    else await markIds(sub, body.ids);
    const counters = await readCounters(sub);
    return json(
      200,
      parseResponseBody(UnreadCountSchema, { unread: clampCount(counters?.[UNREAD]) }),
      { correlationId },
    );
  },
);
