// Tests of the grouped notification writer [FR-100] (data-model 2.5, 2.6, T002 F-03 F-04 F-09).
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { notificationIdAt } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { FakeTable } from './fake-table.ts';
import { SUB, USER_PK, notifications } from './scenario.ts';
import {
  GROUPED_PUTS_MAX,
  writeNotification,
  writeNotifications,
  type NotificationInput,
} from './write.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let table: FakeTable;
const NOW = new Date('2026-11-24T08:00:41.000Z');

const input = (n: number, over: Partial<NotificationInput> = {}): NotificationInput => ({
  sub: SUB,
  type: 'reminder',
  at: '2026-11-24T08:00:00.000Z',
  dedupeKey: `NE#pet#series#${n}#L007#slot`,
  titleKey: 'notifications.reminder.lead',
  params: { petName: 'Rex' },
  now: NOW,
  ...over,
});

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
  table = new FakeTable();
  table.install(ddb);
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('writeNotifications', () => {
  it('[FR-100] [F-09] writes n notifications and counts n in ONE transaction (n puts + 1 counter update)', async () => {
    const out = await writeNotifications(SUB, [input(1), input(2), input(3)]);
    expect(out.map((o) => o.created)).toEqual([true, true, true]);
    const calls = ddb.commandCalls(TransactWriteCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0].input.TransactItems).toHaveLength(4);
    expect(notifications(table)).toHaveLength(3);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({
      unreadNotifications: 3,
      entityType: 'UserCounters',
    });
  });

  it('[F-03] ids are deterministic from `at` and the dedupe key; inputs with the same id are written once', async () => {
    const out = await writeNotifications(SUB, [input(1), input(1), input(2)]);
    expect(out).toHaveLength(2);
    expect(out[0]!.notificationId).toBe(notificationIdAt(input(1).at, input(1).dedupeKey));
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 2 });
  });

  it('[F-03] a retried group falls back to one write each: existing ones are no-ops, the counter counts only new ones', async () => {
    await writeNotification(input(1));
    const out = await writeNotifications(SUB, [input(1), input(2), input(3)]);
    expect(out.map((o) => o.created)).toEqual([false, true, true]);
    expect(notifications(table)).toHaveLength(3);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 3 });
  });

  it('[F-04] a "mark all read" committed after createdAt moves createdAt past it, once', async () => {
    table.put({
      PK: USER_PK,
      SK: 'COUNTERS',
      unreadNotifications: 0,
      notificationsReadBefore: '2026-11-24T08:05:00.000Z',
    });
    await writeNotifications(SUB, [input(1), input(2)]);
    const created = notifications(table).map((n) => String(n.createdAt));
    expect(created.every((c) => c > '2026-11-24T08:05:00.000Z')).toBe(true);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 2 });
  });

  it('[FR-100] more than 99 notifications are split in chunks of 99', async () => {
    const inputs = Array.from({ length: GROUPED_PUTS_MAX + 2 }, (_, i) => input(i));
    await writeNotifications(SUB, inputs);
    const sizes = ddb
      .commandCalls(TransactWriteCommand)
      .map((c) => c.args[0].input.TransactItems!.length);
    expect(sizes[0]).toBe(GROUPED_PUTS_MAX + 1);
    expect(notifications(table)).toHaveLength(GROUPED_PUTS_MAX + 2);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({
      unreadNotifications: GROUPED_PUTS_MAX + 2,
    });
  });

  it('[FR-100] rejects an input of another user and writes nothing for an empty list', async () => {
    await expect(writeNotifications(SUB, [input(1, { sub: 'other' })])).rejects.toThrow();
    expect(await writeNotifications(SUB, [])).toEqual([]);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});
