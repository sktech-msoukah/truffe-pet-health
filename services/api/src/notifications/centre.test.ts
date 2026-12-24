// Tests of the notification centre routes [US-036] [FR-100] (CL-17, data-model AP-23 / 004-J, T002 F-04).
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { InvalidCursorError } from '../platform/errors.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { centreType, getUnreadCount, listNotifications, markNotificationsRead } from './centre.ts';

vi.mock('../platform/cursor.ts', () => ({
  encodeCursor: vi.fn((input: { q: string; k: Record<string, unknown> }) =>
    Promise.resolve(Buffer.from(JSON.stringify(input)).toString('base64url')),
  ),
  decodeCursor: vi.fn((cursor: string, expected: { q: string; partitionKey: string }) => {
    let parsed: { q: string; k: Record<string, unknown> };
    try {
      parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as typeof parsed;
    } catch {
      return Promise.reject(new InvalidCursorError());
    }
    if (parsed.q !== expected.q || parsed.k.PK !== expected.partitionKey)
      return Promise.reject(new InvalidCursorError());
    return Promise.resolve(parsed.k);
  }),
}));

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const OTHER = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const ID1 = '01JDX5K8Q2N3V4W5X6Y7Z8A9B1';
const ID2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9B2';
const ID3 = '01JDX5K8Q2N3V4W5X6Y7Z8A9B3';

const list = withPlatform(listNotifications);
const unreadCount = withPlatform(getUnreadCount);
const markRead = withPlatform(markNotificationsRead);

const activeProfile = () =>
  Promise.resolve({
    status: 'active',
    tokensValidAfter: '1970-01-01T00:00:00.000Z',
    consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
  });

const notif = (id: string, over: Record<string, unknown> = {}) => ({
  PK: `USER#${SUB}`,
  SK: `NOTIF#${id}`,
  entityType: 'Notification',
  type: 'reminder',
  channel: 'inapp',
  read: false,
  titleKey: 'notifications.reminder.lead',
  params: { petName: 'Rex' },
  link: '/app/calendar?occurrence=x',
  createdAt: '2026-12-20T08:00:00.000Z',
  expiresAt: 4_102_444_800, // year 2100
  ...over,
});

let counters: Record<string, unknown> | undefined;
let items: Record<string, unknown>[];

const callList = (query?: Record<string, string>) =>
  list(
    jwtEvent({ path: '/v1/notifications', ...(query ? { queryStringParameters: query } : {}) }),
    lambdaContext(),
  );
const callMark = (body: unknown) =>
  markRead(
    jwtEvent({ method: 'POST', path: '/v1/notifications/read', body: JSON.stringify(body) }),
    lambdaContext(),
  );
const queryInput = (n = 0) => ddb.commandCalls(QueryCommand)[n]!.args[0].input;
const updateInputs = () => ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
const transactItems = (n = 0) =>
  ddb.commandCalls(TransactWriteCommand)[n]!.args[0].input.TransactItems!;

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  clearSessionCache();
  setDefaultProfileReader(activeProfile);
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
  counters = { unreadNotifications: 1 };
  items = [];
  ddb
    .on(GetCommand)
    .callsFake((input: { Key: { SK: string } }) =>
      input.Key.SK === 'COUNTERS' ? { Item: counters } : {},
    );
  ddb.on(QueryCommand).callsFake(() => ({ Items: items }));
  ddb
    .on(BatchGetCommand)
    .callsFake(
      (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => ({
        Responses: {
          main: items.filter((i) =>
            input.RequestItems.main!.Keys.some((k) => k.PK === i.PK && k.SK === i.SK),
          ),
        },
      }),
    );
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
});

describe('GET /v1/notifications', () => {
  it('[FR-100] lists the caller newest first, default 20, with the stored fields', async () => {
    items = [notif(ID2), notif(ID1, { link: undefined })];
    const res = asStructured(await callList());
    expect(res.statusCode).toBe(200);
    const q = queryInput();
    expect(q.ScanIndexForward).toBe(false);
    expect(q.Limit).toBe(20);
    expect(q.ExpressionAttributeValues).toEqual({ ':pk': `USER#${SUB}`, ':prefix': 'NOTIF#' });
    const body = bodyOf(res) as { items: Record<string, unknown>[]; unread: number };
    expect(body.items.map((i) => i.notificationId)).toEqual([ID2, ID1]);
    expect(body.items[0]).toMatchObject({
      type: 'reminder',
      titleKey: 'notifications.reminder.lead',
      params: { petName: 'Rex' },
      link: '/app/calendar?occurrence=x',
      read: false,
      createdAt: '2026-12-20T08:00:00.000Z',
    });
    expect(body.items[1]).not.toHaveProperty('link');
    expect(body.items).toHaveLength(2);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(1);
  });

  it('[FR-100] shows read through notificationsReadBefore without a write', async () => {
    counters = { unreadNotifications: 1, notificationsReadBefore: '2026-12-20T08:00:00.000Z' };
    items = [
      notif(ID3, { createdAt: '2026-12-21T08:00:00.000Z' }),
      notif(ID2, { createdAt: '2026-12-20T08:00:00.000Z' }),
      notif(ID1, { read: true, createdAt: '2026-12-22T08:00:00.000Z' }),
    ];
    const body = bodyOf(asStructured(await callList())) as {
      items: { notificationId: string; read: boolean }[];
      unread: number;
    };
    expect(body.items.map((i) => i.read)).toEqual([false, true, true]);
    expect(body.unread).toBe(1);
    expect(updateInputs()).toHaveLength(0);
  });

  it('[FR-100] maps the legacy 002 type export-ready to export_ready', async () => {
    items = [notif(ID1, { type: 'export-ready' })];
    const body = bodyOf(asStructured(await callList())) as { items: { type: string }[] };
    expect(body.items[0]!.type).toBe('export_ready');
    expect(centreType('export-ready')).toBe('export_ready');
    expect(centreType('security_password_changed')).toBe('security_password_changed');
  });

  it('[FR-100] hides expired items (TTL deletion is asynchronous)', async () => {
    items = [notif(ID2, { expiresAt: 1 }), notif(ID1)];
    const body = bodyOf(asStructured(await callList())) as { items: { notificationId: string }[] };
    expect(body.items.map((i) => i.notificationId)).toEqual([ID1]);
  });

  it('[FR-100] pages with a signed cursor and passes it back as ExclusiveStartKey', async () => {
    counters = { unreadNotifications: 3 };
    ddb.on(QueryCommand).resolvesOnce({
      Items: [notif(ID3)],
      LastEvaluatedKey: { PK: `USER#${SUB}`, SK: `NOTIF#${ID3}` },
    });
    const first = bodyOf(asStructured(await callList({ limit: '1' }))) as {
      nextCursor: string;
      unread: number;
    };
    expect(queryInput().Limit).toBe(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(first.unread).toBe(3);

    ddb.on(QueryCommand).resolves({ Items: [notif(ID2)] });
    const second = asStructured(await callList({ cursor: first.nextCursor }));
    expect(second.statusCode).toBe(200);
    expect(queryInput(1).ExclusiveStartKey).toEqual({
      PK: `USER#${SUB}`,
      SK: `NOTIF#${ID3}`,
    });
    expect(bodyOf(second)).not.toHaveProperty('nextCursor');
  });

  it('[NFR-010] refuses a tampered, foreign or malformed cursor with INVALID_CURSOR', async () => {
    const foreign = Buffer.from(
      JSON.stringify({
        q: `notifications.list:${OTHER}`,
        k: { PK: `USER#${OTHER}`, SK: `NOTIF#${ID1}` },
      }),
    ).toString('base64url');
    for (const cursor of [foreign, 'garbage']) {
      const res = asStructured(await callList({ cursor }));
      expect(res.statusCode).toBe(400);
      expect((bodyOf(res) as { code: string }).code).toBe('INVALID_CURSOR');
    }
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[FR-100] refuses a cursor whose key is not a notification', async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        q: `notifications.list:${SUB}`,
        k: { PK: `USER#${SUB}`, SK: 'PROFILE' },
      }),
    ).toString('base64url');
    const res = asStructured(await callList({ cursor }));
    expect(res.statusCode).toBe(400);
    expect((bodyOf(res) as { code: string }).code).toBe('INVALID_CURSOR');
  });

  it.each([{ limit: '51' }, { limit: '0' }, { limit: 'x' }, { other: '1' }])(
    '[FR-100] rejects invalid query %j with 400',
    async (query) => {
      const res = asStructured(await callList(query));
      expect(res.statusCode).toBe(400);
      expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    },
  );

  it('[FR-100] answers 401 without an authorizer context', async () => {
    const res = asStructured(
      await list(publicEvent({ path: '/v1/notifications' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(401);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it('[FR-100] self-heals a counter above the list on a complete first page (F-04b)', async () => {
    counters = { unreadNotifications: 5 };
    items = [notif(ID2), notif(ID1, { read: true })];
    const body = bodyOf(asStructured(await callList())) as { unread: number };
    expect(body.unread).toBe(1);
    const [heal] = updateInputs();
    expect(heal).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
      ConditionExpression: '#u = :seen',
      ExpressionAttributeValues: { ':actual': 1, ':seen': 5 },
    });
  });

  it('[FR-100] self-heals a counter below the list, and a missing counter', async () => {
    counters = { unreadNotifications: 0 };
    items = [notif(ID2), notif(ID1)];
    expect((bodyOf(asStructured(await callList())) as { unread: number }).unread).toBe(2);
    counters = undefined;
    expect((bodyOf(asStructured(await callList())) as { unread: number }).unread).toBe(2);
    expect(updateInputs()[1]!.ConditionExpression).toBe('attribute_not_exists(#u)');
  });

  it('[FR-100] does not write when the counter is right, absent with an empty list, or the page is partial', async () => {
    items = [notif(ID1)];
    await callList();
    counters = undefined;
    items = [];
    await callList();
    counters = { unreadNotifications: 9 };
    ddb.on(QueryCommand).resolves({
      Items: [notif(ID1)],
      LastEvaluatedKey: { PK: `USER#${SUB}`, SK: `NOTIF#${ID1}` },
    });
    await callList();
    const cursor = Buffer.from(
      JSON.stringify({
        q: `notifications.list:${SUB}`,
        k: { PK: `USER#${SUB}`, SK: `NOTIF#${ID1}` },
      }),
    ).toString('base64url');
    ddb.on(QueryCommand).resolves({ Items: [notif(ID2)] });
    await callList({ cursor });
    expect(updateInputs()).toHaveLength(0);
  });

  it('[FR-100] keeps the clamped counter when the heal loses a race', async () => {
    counters = { unreadNotifications: 5 };
    items = [notif(ID1)];
    ddb
      .on(UpdateCommand)
      .rejects(Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' }));
    const res = asStructured(await callList());
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as { unread: number }).unread).toBe(5);
  });

  it('[FR-100] never uses Scan and reads only the caller partition', async () => {
    items = [notif(ID1)];
    await callList();
    expect(ddb.calls().map((c) => c.args[0].constructor.name)).not.toContain('ScanCommand');
    expect(JSON.stringify(ddb.calls().map((c) => c.args[0].input))).not.toContain(OTHER);
  });
});

describe('GET /v1/notifications/unread-count', () => {
  const call = () =>
    unreadCount(jwtEvent({ path: '/v1/notifications/unread-count' }), lambdaContext());

  it('[FR-100] returns the counter', async () => {
    counters = { unreadNotifications: 4 };
    const res = asStructured(await call());
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ unread: 4 });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
  });

  it.each([[-3], [undefined]])('[FR-100] clamps %s at 0', async (value) => {
    counters = value === undefined ? undefined : { unreadNotifications: value };
    expect(bodyOf(asStructured(await call()))).toEqual({ unread: 0 });
  });

  it('[FR-100] answers 401 without an authorizer context', async () => {
    const res = asStructured(
      await unreadCount(publicEvent({ path: '/v1/notifications/unread-count' }), lambdaContext()),
    );
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /v1/notifications/read', () => {
  it('[FR-100] marks an unread item read in one transaction with the counter, and returns the count', async () => {
    counters = { unreadNotifications: 2 };
    items = [notif(ID1)];
    ddb.on(GetCommand).callsFake(() => ({ Item: counters }));
    const res = asStructured(await callMark({ ids: [ID1] }));
    expect(res.statusCode).toBe(200);
    const [flag, count] = transactItems();
    expect(flag!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: `NOTIF#${ID1}` },
      ConditionExpression: 'attribute_exists(PK) AND #r = :false',
    });
    expect(count!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
      ConditionExpression: '#u > :zero AND (attribute_not_exists(#rb) OR #rb < :createdAt)',
      ExpressionAttributeValues: { ':minus': -1, ':createdAt': '2026-12-20T08:00:00.000Z' },
    });
    expect(bodyOf(res)).toEqual({ unread: 2 });
  });

  it('[FR-100] ignores unknown ids and items already read (flag or watermark)', async () => {
    counters = { unreadNotifications: 1, notificationsReadBefore: '2026-12-20T08:00:00.000Z' };
    items = [notif(ID1, { read: true }), notif(ID2)];
    const res = asStructured(await callMark({ ids: [ID1, ID2, ID3] }));
    expect(res.statusCode).toBe(200);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(updateInputs()).toHaveLength(0);
  });

  it('[FR-100] reads only the caller keys, so another account ids are unknown ids', async () => {
    items = [notif(ID1, { PK: `USER#${OTHER}` })];
    await callMark({ ids: [ID1] });
    const keysAsked = ddb.commandCalls(BatchGetCommand)[0]!.args[0].input.RequestItems!.main!.Keys;
    expect(keysAsked).toEqual([{ PK: `USER#${SUB}`, SK: `NOTIF#${ID1}` }]);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-100] marks several ids one transaction each, in order', async () => {
    items = [notif(ID1), notif(ID2, { createdAt: '2026-12-21T08:00:00.000Z' })];
    await callMark({ ids: [ID2, ID1] });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    expect(transactItems(0)[0]!.Update!.Key!.SK).toBe(`NOTIF#${ID2}`);
    expect(transactItems(1)[0]!.Update!.Key!.SK).toBe(`NOTIF#${ID1}`);
  });

  it('[FR-100] falls back to a plain flag when only the counter condition fails (F-04)', async () => {
    items = [notif(ID1)];
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: [{ Code: 'None' }, { Code: 'ConditionalCheckFailed' }],
      }),
    );
    const res = asStructured(await callMark({ ids: [ID1] }));
    expect(res.statusCode).toBe(200);
    expect(updateInputs()).toHaveLength(1);
    expect(updateInputs()[0]).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: `NOTIF#${ID1}` },
      UpdateExpression: 'SET #r = :true',
      ConditionExpression: 'attribute_exists(PK)',
    });
  });

  it('[FR-100] does nothing more when the item was read concurrently', async () => {
    items = [notif(ID1)];
    ddb.on(TransactWriteCommand).rejects(
      Object.assign(new Error('cancelled'), {
        name: 'TransactionCanceledException',
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
      }),
    );
    expect(asStructured(await callMark({ ids: [ID1] })).statusCode).toBe(200);
    expect(updateInputs()).toHaveLength(0);
  });

  it('[FR-100] marks all with one counters write, no item loop', async () => {
    counters = { unreadNotifications: 7 };
    ddb.on(GetCommand).callsFake(() => ({ Item: { unreadNotifications: 0 } }));
    const res = asStructured(await callMark({ all: true }));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ unread: 0 });
    const writes = updateInputs();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
      UpdateExpression: expect.stringContaining('#rb = :now') as unknown,
      ConditionExpression: 'attribute_not_exists(#rb) OR #rb < :now',
      ExpressionAttributeValues: { ':zero': 0, ':now': expect.stringMatching(/Z$/) as unknown },
    });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-100] tolerates a concurrent later mark all', async () => {
    ddb
      .on(UpdateCommand)
      .rejects(Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' }));
    expect(asStructured(await callMark({ all: true })).statusCode).toBe(200);
  });

  it('[FR-100] rethrows an unexpected failure as a 500 without leaking it', async () => {
    ddb.on(UpdateCommand).rejects(new Error('boom secret'));
    const res = asStructured(await callMark({ all: true }));
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('boom');
  });

  it.each([
    ['empty body', {}],
    [
      '51 ids',
      {
        ids: Array.from(
          { length: 51 },
          (_, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A${String(100 + i).padStart(3, '0')}`,
        ),
      },
    ],
    ['no ids', { ids: [] }],
    ['duplicate ids', { ids: [ID1, ID1] }],
    ['bad id', { ids: ['nope'] }],
    ['all false', { all: false }],
    ['ids and all', { ids: [ID1], all: true }],
  ])('[FR-100] rejects %s with 400', async (_name, body) => {
    const res = asStructured(await callMark(body));
    expect(res.statusCode).toBe(400);
    expect(ddb.calls().filter((c) => !(c.args[0] instanceof GetCommand))).toHaveLength(0);
  });

  it('[FR-100] accepts exactly 50 ids', async () => {
    const ids = Array.from(
      { length: 50 },
      (_, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A${String(100 + i).padStart(3, '0')}`,
    );
    expect(asStructured(await callMark({ ids })).statusCode).toBe(200);
  });

  it('[FR-100] answers 401 without an authorizer context', async () => {
    const res = asStructured(
      await markRead(
        publicEvent({ method: 'POST', path: '/v1/notifications/read', body: '{"all":true}' }),
        lambdaContext(),
      ),
    );
    expect(res.statusCode).toBe(401);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});
