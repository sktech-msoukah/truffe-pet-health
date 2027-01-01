// Tests of the single notification writer [FR-100] [FR-099] [FR-105] (plan D12, data-model 2.5 / 2.6, T002 F-03 F-04 F-14).
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { notificationIdAt } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { writeNotification, type NotificationInput } from './write.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = new Date('2026-11-24T08:00:41.000Z');

const input: NotificationInput = {
  sub: SUB,
  type: 'reminder',
  at: '2026-11-24T08:00:00.000Z',
  dedupeKey: 'NE#pet#series#000001#L007#2026-11-24T08:00:00Z',
  titleKey: 'notifications.reminder.lead',
  params: { dueDate: '2026-12-01', petName: 'Rex' },
  link: '/app/calendar?occurrence=x',
  petId: PET,
  now: NOW,
};

const cancelled = (...codes: (string | undefined)[]) =>
  Object.assign(new Error('cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: codes.map((c, i) =>
      c === undefined
        ? { Code: 'None' }
        : {
            Code: c,
            ...(i === 1 && c === 'ConditionalCheckFailed'
              ? {
                  Item: {
                    unreadNotifications: { N: '2' },
                    notificationsReadBefore: { S: '2026-11-24T08:05:00.000Z' },
                  },
                }
              : {}),
          },
    ),
  });

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
});
afterEach(() => expectAllCommandsSafe(ddb));

const sent = () =>
  ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);

describe('writeNotification', () => {
  it('[FR-100] puts the NOTIF and counts it in one transaction, with a deterministic id from `at`', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const out = await writeNotification(input);
    expect(out).toEqual({
      notificationId: notificationIdAt(input.at, input.dedupeKey),
      created: true,
    });
    const [put, counter] = sent()[0]!;
    expect(put!.Put!.Item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: `NOTIF#${out.notificationId}`,
      entityType: 'Notification',
      type: 'reminder',
      channel: 'inapp',
      read: false,
      createdAt: NOW.toISOString(),
      expiresAt: Math.floor(NOW.getTime() / 1000) + 396 * 86_400,
    });
    expect(put!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(counter!.Update!.Key).toEqual({ PK: `USER#${SUB}`, SK: 'COUNTERS' });
    expect(counter!.Update!.UpdateExpression).toContain('ADD #un :one');
    expect(counter!.Update!.ConditionExpression).toContain('#rb < :createdAt');
    expect(counter!.Update!.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
  });

  it('[NFR-020] [CL-30] a document_rejected notification expires after 30 days, other types keep 13 months', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await writeNotification({
      ...input,
      type: 'document_rejected',
      dedupeKey: 'document#d#rejected',
    });
    const [put] = sent()[0]!;
    expect(put!.Put!.Item!.expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 30 * 86_400);
  });

  it('[FR-099] [FR-055] a reminder notification carries a top-level petId (F-14)', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await writeNotification(input);
    expect(sent()[0]![0]!.Put!.Item!.petId).toBe(PET);
  });

  it('[FR-017] a security notification has no petId and no link when none is given', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await writeNotification({
      sub: SUB,
      type: 'security_password_changed',
      at: NOW.toISOString(),
      dedupeKey: 'security#password#e1',
      titleKey: 'notifications.security.passwordChanged',
      params: {},
    });
    const item = sent()[0]![0]!.Put!.Item!;
    expect('petId' in item).toBe(false);
    expect('link' in item).toBe(false);
  });

  it('[NFR-006] the id depends on `at` and the dedupe key, not on the clock (a retry rewrites the same key)', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await writeNotification(input);
    await writeNotification({ ...input, now: new Date('2026-11-24T09:30:00.000Z') });
    const [first, second] = sent().map((items) => items[0]!.Put!.Item!.SK as string);
    expect(first).toBe(second);
    await writeNotification({ ...input, dedupeKey: 'other' });
    expect(sent()[2]![0]!.Put!.Item!.SK).not.toBe(first);
  });

  it('[FR-100] a duplicate NOTIF put counts as success and does not touch the counter again (F-03)', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled('ConditionalCheckFailed', undefined));
    const out = await writeNotification(input);
    expect(out.created).toBe(false);
    expect(sent()).toHaveLength(1);
  });

  it('[FR-100] when only the counter condition fails ("mark all" later than createdAt), retries once after notificationsReadBefore (F-04)', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(cancelled(undefined, 'ConditionalCheckFailed'))
      .resolves({});
    const out = await writeNotification(input);
    expect(out.created).toBe(true);
    const calls = sent();
    expect(calls).toHaveLength(2);
    expect(calls[1]![0]!.Put!.Item!.createdAt).toBe('2026-11-24T08:05:00.001Z');
    expect(calls[1]![0]!.Put!.Item!.SK).toBe(calls[0]![0]!.Put!.Item!.SK);
    expect(calls[1]![1]!.Update!.ExpressionAttributeValues![':createdAt']).toBe(
      '2026-11-24T08:05:00.001Z',
    );
  });

  it('[FR-100] the retry for the counter condition is made once only', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled(undefined, 'ConditionalCheckFailed'));
    await expect(writeNotification(input)).rejects.toThrow();
    expect(sent()).toHaveLength(2);
  });

  it('[NFR-034] a transaction conflict is retried a bounded number of times, then 503, never swallowed', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled('TransactionConflict', 'TransactionConflict'));
    await expect(writeNotification(input)).rejects.toMatchObject({
      name: 'ServiceUnavailableError',
    });
    expect(sent()).toHaveLength(3);
  });

  it('[NFR-034] any other error is rethrown untouched', async () => {
    const boom = new Error('boom');
    ddb.on(TransactWriteCommand).rejects(boom);
    await expect(writeNotification(input)).rejects.toBe(boom);
  });
});
