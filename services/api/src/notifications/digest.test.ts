// Tests of the weekly digest (CL-21, AP-22) [FR-104] [FR-102] [NFR-006].
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { computeDigest, isDigestEmpty } from './digest.ts';
import { FakeTable } from './fake-table.ts';
import { buildDigestEntry } from './materialise.ts';
import {
  PET,
  SUB,
  USER_PK,
  entry,
  marker,
  seedPet,
  seedProfile,
  seedReminder,
} from './scenario.ts';
import { processUserGroup, type SenderDeps } from './sender.ts';

vi.mock('./unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let table: FakeTable;
const deliver = vi.fn();
const MONDAY = new Date('2026-11-30T08:02:00.000Z'); // 09:02 Paris, slot 2026-11-30T08:00
const DIGEST_PROFILE = { notify: { sendTime: '09:00', emailReminders: true, weeklyDigest: true } };

const deps = (now = MONDAY): SenderDeps => ({
  mailer: { deliver },
  getEmail: () => Promise.resolve({ email: 'owner@example.com', verified: true }),
  now: () => now,
  config: { webBase: 'https://app.example.com', apiBase: 'https://api.example.com', env: 'dev' },
  groupPace: () => Promise.resolve(),
  sendPace: () => Promise.resolve(),
});

const seedDigestEntry = (): string => {
  const item = buildDigestEntry({
    sub: SUB,
    profile: { timeZone: 'Europe/Paris', sendTime: '09:00' },
    now: new Date('2026-11-24T10:00:00.000Z'),
  });
  table.put(item);
  return item.SK;
};

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
  table = new FakeTable();
  table.install(ddb);
  deliver.mockReset().mockResolvedValue({ outcome: 'sent', messageId: 'm1' });
  seedProfile(table, DIGEST_PROFILE);
  seedPet(table);
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('computeDigest', () => {
  it('[FR-104] lists overdue and this-week items, with the projected occurrences of a series', async () => {
    seedReminder(table, {
      dueDate: '2026-11-30',
      series: {
        anchorDate: '2026-11-30',
        recurrence: { type: 'every', every: 3, unit: 'day', ends: { type: 'never' } },
      },
    });
    seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB', dueDate: '2026-11-25' });
    const d = await computeDigest(SUB, 'Europe/Paris', MONDAY);
    expect(d.overdue.map((i) => i.dueDate)).toEqual(['2026-11-25']);
    expect(d.upcoming.map((i) => i.dueDate)).toEqual(['2026-11-30', '2026-12-03', '2026-12-06']);
    expect(d.upcoming[0]).toMatchObject({ petId: PET, petName: 'Rex', state: 'due_today' });
  });

  it('[FR-104] [DM-1] a rescheduled projected override is not listed at its original date, a skipped one is not listed', async () => {
    seedReminder(table, {
      dueDate: '2026-11-30',
      series: {
        anchorDate: '2026-11-30',
        recurrence: { type: 'every', every: 3, unit: 'day', ends: { type: 'never' } },
        // seq 2 (2026-12-03) was rescheduled, seq 3 (2026-12-06) was skipped from the calendar.
        materialisedSeqs: new Set([2, 3]),
      },
    });
    const d = await computeDigest(SUB, 'Europe/Paris', MONDAY);
    expect(d.upcoming.map((i) => i.dueDate)).toEqual(['2026-11-30']);
  });

  it('[FR-104] drops snoozed items, items of a pet that is not active, and items beyond today + 7', async () => {
    seedReminder(table, { dueDate: '2026-11-30', occurrence: { snoozedUntil: '2026-12-02' } });
    seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB', dueDate: '2026-12-20' });
    expect(isDigestEmpty(await computeDigest(SUB, 'Europe/Paris', MONDAY))).toBe(true);
    table.rows.delete(`PET#${PET}|GSI1COPY`);
    seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HC', dueDate: '2026-12-01' });
    expect(isDigestEmpty(await computeDigest(SUB, 'Europe/Paris', MONDAY))).toBe(true);
  });
});

describe('sender: digest', () => {
  it('[FR-102] [FR-104] merges the digest with the reminders of the same slot in ONE email, and plans next Monday', async () => {
    const digestSk = seedDigestEntry();
    const [r] = seedReminder(table, { dueDate: '2026-12-01', leadDays: [1] });
    expect(r!.slot).toBe('2026-11-30T08:00');
    const res = await processUserGroup(SUB, [digestSk, r!.SK], deps());
    expect(res.emailsSent).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    const content = (deliver.mock.calls[0]![0] as { content: { text: string; kind: string } })
      .content;
    expect(content.kind).toBe('reminder');
    expect(content.text).toContain('Rex');
    expect(marker(table, '2026-11-30T08:00')).toMatchObject({
      state: 'sent',
      includesDigest: true,
    });
    expect(marker(table, '2026-11-30T08:00')!.entrySks).toHaveLength(2);
    expect(entry(table, digestSk)).toMatchObject({ status: 'sent', outcomes: { email: 'sent' } });
    const next = table.get(USER_PK, 'NE#DIGEST#2026-12-07');
    expect(next).toMatchObject({ status: 'pending', kind: 'digest', slot: '2026-12-07T08:00' });
  });

  it('[FR-104] a digest alone is sent as a digest email', async () => {
    const digestSk = seedDigestEntry();
    seedReminder(table, { dueDate: '2026-12-01' });
    await processUserGroup(SUB, [digestSk], deps());
    expect((deliver.mock.calls[0]![0] as { content: { kind: string } }).content.kind).toBe(
      'digest',
    );
    expect(table.get(USER_PK, 'NE#DIGEST#2026-12-07')).toBeDefined();
  });

  it('[FR-104] an empty digest is skipped (empty), nothing is sent, next Monday is planned', async () => {
    const digestSk = seedDigestEntry();
    await processUserGroup(SUB, [digestSk], deps());
    expect(deliver).not.toHaveBeenCalled();
    expect(marker(table, '2026-11-30T08:00')).toBeUndefined();
    expect(entry(table, digestSk)).toMatchObject({ status: 'skipped', reason: 'empty' });
    expect(table.get(USER_PK, 'NE#DIGEST#2026-12-07')).toBeDefined();
  });

  it('[FR-104] the digest switch is re-checked at send time: off -> skipped, no next entry', async () => {
    const digestSk = seedDigestEntry();
    seedReminder(table, { dueDate: '2026-12-01' });
    seedProfile(table, {
      notify: { sendTime: '09:00', emailReminders: true, weeklyDigest: false },
    });
    await processUserGroup(SUB, [digestSk], deps());
    expect(deliver).not.toHaveBeenCalled();
    expect(entry(table, digestSk)).toMatchObject({ status: 'skipped', reason: 'EMAIL_DISABLED' });
    expect(table.get(USER_PK, 'NE#DIGEST#2026-12-07')).toBeUndefined();
  });

  it('[FR-104] the next-Monday put is idempotent across a retried sender', async () => {
    const digestSk = seedDigestEntry();
    seedReminder(table, { dueDate: '2026-12-01' });
    await processUserGroup(SUB, [digestSk], deps());
    const next = table.get(USER_PK, 'NE#DIGEST#2026-12-07')!;
    await processUserGroup(SUB, [digestSk], deps());
    expect(table.get(USER_PK, 'NE#DIGEST#2026-12-07')).toEqual(next);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});
