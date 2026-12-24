// Idempotency suite of the sender [NFR-006] [FR-102] [FR-100] (data-model 2.4, 2.5, T002 F-03 F-06 F-08 F-09):
// one email and one in-app notification per entry whatever is retried, interleaved or crashed.
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { FakeTable } from './fake-table.ts';
import {
  CLOCK,
  SLOT,
  SUB,
  USER_PK,
  entry,
  marker,
  notifications,
  seedPet,
  seedProfile,
  seedReminder,
} from './scenario.ts';
import { processUserGroup, type SenderDeps } from './sender.ts';

vi.mock('./unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let table: FakeTable;
const deliver = vi.fn();
let now = CLOCK;

const deps = (): SenderDeps => ({
  mailer: { deliver },
  getEmail: () => Promise.resolve({ email: 'owner@example.com', verified: true }),
  now: () => now,
  config: { webBase: 'https://app.example.com', apiBase: 'https://api.example.com', env: 'dev' },
  groupPace: () => Promise.resolve(),
  sendPace: () => Promise.resolve(),
});

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
  table = new FakeTable();
  table.install(ddb);
  now = CLOCK;
  deliver.mockReset().mockResolvedValue({ outcome: 'sent', messageId: 'm1' });
  seedProfile(table);
  seedPet(table);
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('sender idempotency', () => {
  it('[NFR-006] a retried sender after a crash before the marker sends once and writes one notification', async () => {
    const [e] = seedReminder(table);
    let crashed = false;
    table.failNext = (kind, input) => {
      if (!crashed && kind === 'Put' && String(input.Item?.SK).startsWith('SENT#')) {
        crashed = true;
        return new Error('timeout');
      }
      return undefined;
    };
    await expect(processUserGroup(SUB, [e!.SK], deps())).rejects.toThrow('timeout');
    expect(notifications(table)).toHaveLength(1);
    expect(deliver).not.toHaveBeenCalled();
    await processUserGroup(SUB, [e!.SK], deps());
    await processUserGroup(SUB, [e!.SK], deps());
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(notifications(table)).toHaveLength(1);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 1 });
  });

  it('[NFR-006] [F-06] a Lambda timeout during SES (marker `sending`) is never resent by a later run', async () => {
    const [e] = seedReminder(table);
    deliver.mockRejectedValueOnce(new Error('lambda timeout'));
    await expect(processUserGroup(SUB, [e!.SK], deps())).rejects.toThrow('lambda timeout');
    expect(marker(table)).toMatchObject({ state: 'sending' });
    now = new Date('2026-11-24T08:30:00.000Z');
    const res = await processUserGroup(SUB, [e!.SK], deps());
    expect(res).toMatchObject({ status: 'done', stuck: true });
    expect(deliver).toHaveBeenCalledTimes(1);
    // 10.2 B (CR-10): the entry is finalised, the marker stays `sending` as evidence
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:SES_UNKNOWN' },
    });
    expect(marker(table)).toMatchObject({ state: 'sending' });
  });

  it('[NFR-006] [F-06] [CR-02] deliver() is called at most once per marker across unknown -> park -> stuck, however often it runs', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue({ outcome: 'failed', answered: false, errorName: 'TimeoutError' });
    for (const t of ['08:02', '08:07', '08:12', '08:21', '08:26', '08:40']) {
      now = new Date(`2026-11-24T${t}:00.000Z`);
      await processUserGroup(SUB, [e!.SK], deps());
    }
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:SES_UNKNOWN' },
    });
    expect(notifications(table)).toHaveLength(1);
  });

  it('[NFR-006] [FR-102] two concurrent groups for the same user and slot send one email and one notification', async () => {
    const [e] = seedReminder(table);
    const [a, b] = await Promise.all([
      processUserGroup(SUB, [e!.SK], deps()),
      processUserGroup(SUB, [e!.SK], deps()),
    ]);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(notifications(table)).toHaveLength(1);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 1 });
    expect([a.status, b.status].sort()).toContain('done');
    expect(entry(table, e!.SK)).toMatchObject({ status: 'sent' });
  });

  it('[NFR-006] an SES failure followed by a retry delivers exactly one email', async () => {
    const [e] = seedReminder(table);
    deliver
      .mockResolvedValueOnce({ outcome: 'failed', answered: true, errorName: 'ServiceUnavailable' })
      .mockResolvedValue({ outcome: 'sent', messageId: 'm2' });
    await processUserGroup(SUB, [e!.SK], deps());
    now = new Date('2026-11-24T08:12:00.000Z');
    await processUserGroup(SUB, [e!.SK], deps());
    now = new Date('2026-11-24T08:40:00.000Z');
    await processUserGroup(SUB, [e!.SK], deps());
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(marker(table)).toMatchObject({ state: 'sent', sesMessageId: 'm2' });
  });

  it('[FR-100] [F-03] duplicate in-app writes: an existing notification of the group is not counted twice', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB' });
    // First pass crashes after the grouped notifications and before the entries: both notifications exist.
    let crashed = false;
    table.failNext = (kind, input) => {
      if (!crashed && kind === 'Put' && String(input.Item?.SK).startsWith('SENT#')) {
        crashed = true;
        return new Error('crash');
      }
      return undefined;
    };
    await expect(processUserGroup(SUB, [a!.SK, b!.SK], deps())).rejects.toThrow('crash');
    const calls = ddb.commandCalls(TransactWriteCommand).length;
    await processUserGroup(SUB, [a!.SK, b!.SK], deps());
    expect(ddb.commandCalls(TransactWriteCommand).length).toBeGreaterThan(calls); // the grouped retry was cancelled
    expect(notifications(table)).toHaveLength(2);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 2 });
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('[F-08] re-planning an occurrence overwrites the entry: the old sender never marks the new plan sent', async () => {
    const [e] = seedReminder(table);
    deliver.mockImplementation(() => {
      // replaceEntries rewrites the deterministic key with a new plan while the old run is in flight
      table.put({
        ...e!,
        slot: '2026-11-24T09:00',
        GSI2PK: 'SLOT#2026-11-24T09:00#1',
        status: 'pending',
      });
      return Promise.resolve({ outcome: 'sent', messageId: 'm1' });
    });
    await processUserGroup(SUB, [e!.SK], deps());
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending', slot: '2026-11-24T09:00' });
    expect(marker(table)).toMatchObject({ state: 'sent' });
    expect(marker(table, SLOT)).toBeDefined();
  });
});
