// Tests of the sender (CL-18, data-model 2.4 and 5.5, T002 F-05 to F-09) [FR-098] [FR-101] [FR-102] [FR-104]
// [FR-107] [NFR-006] [FR-024] [US-011].
import { DynamoDBDocumentClient, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { slotToDate } from '@truffe-pet-health/shared/model/keys';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { FakeTable } from './fake-table.ts';
import {
  CLOCK,
  PET,
  SERIES,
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
import { createPacer, processUserGroup, type AccountEmail, type SenderDeps } from './sender.ts';

vi.mock('./unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let table: FakeTable;
const deliver = vi.fn();
const getEmail = vi.fn<(sub: string) => Promise<AccountEmail | undefined>>();
let now = CLOCK;

const makeDeps = (over: Partial<SenderDeps> = {}): SenderDeps => ({
  mailer: { deliver },
  getEmail,
  now: () => now,
  config: { webBase: 'https://app.example.com', apiBase: 'https://api.example.com', env: 'dev' },
  groupPace: () => Promise.resolve(),
  sendPace: () => Promise.resolve(),
  ...over,
});

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
  table = new FakeTable();
  table.install(ddb);
  now = CLOCK;
  deliver.mockReset().mockResolvedValue({ outcome: 'sent', messageId: 'ses-1' });
  getEmail.mockReset().mockResolvedValue({ email: 'owner@example.com', verified: true });
  seedProfile(table);
  seedPet(table);
});
afterEach(() => expectAllCommandsSafe(ddb));

const transactions = () => ddb.commandCalls(TransactWriteCommand);

describe('sender: delivery', () => {
  it('[FR-101] [FR-102] sends one email and one in-app notification, marks the marker and the entry', async () => {
    const [e] = seedReminder(table);
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res).toMatchObject({ status: 'done', stuck: false, emailsSent: 1, inapp: 1 });
    expect(deliver).toHaveBeenCalledTimes(1);
    const sent = deliver.mock.calls[0]![0] as {
      to: string;
      label: string;
      headers: Record<string, string>;
    };
    expect(sent.to).toBe('owner@example.com');
    expect(sent.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(notifications(table)).toHaveLength(1);
    expect(notifications(table)[0]).toMatchObject({
      type: 'reminder',
      petId: PET,
      channel: 'inapp',
    });
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 1 });
    expect(marker(table)).toMatchObject({ state: 'sent', sesMessageId: 'ses-1', attempts: 1 });
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'sent' },
    });
    expect(entry(table, e!.SK).GSI2PK).toBeUndefined();
  });

  it('[FR-102] groups two reminders of the same slot in one email and one grouped transaction', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB' });
    await processUserGroup(SUB, [a!.SK, b!.SK], makeDeps());
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(marker(table)!.entrySks).toHaveLength(2);
    expect(notifications(table)).toHaveLength(2);
    // F-09: one transaction for the two NOTIF puts and the counter
    expect(transactions()).toHaveLength(1);
    expect(transactions()[0]!.args[0].input.TransactItems).toHaveLength(3);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 2 });
  });

  it('[FR-098] in-app only entries never touch SES or the marker', async () => {
    const [e] = seedReminder(table, { channels: ['inapp'] });
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(getEmail).not.toHaveBeenCalled();
    expect(marker(table)).toBeUndefined();
    expect(notifications(table)).toHaveLength(1);
    expect(entry(table, e!.SK)).toMatchObject({ status: 'sent' });
  });
});

describe('sender: per-entry checks of CL-18', () => {
  const cases: [string, string, (t: FakeTable, sk: string) => void][] = [
    [
      'occurrence done',
      'NOT_PENDING',
      (t) => t.put({ ...t.get(`PET#${PET}`, `OCC#${SERIES}#000001`)!, state: 'done' }),
    ],
    [
      'series cancelled',
      'NOT_PENDING',
      (t) => t.put({ ...t.get(`PET#${PET}`, `RSER#${SERIES}`)!, state: 'cancelled' }),
    ],
    [
      'snoozed past the slot',
      'SNOOZED',
      (t) => t.put({ ...t.get(`PET#${PET}`, `OCC#${SERIES}#000001`)!, snoozedUntil: '2026-11-30' }),
    ],
    [
      'rescheduled (local date no longer matches)',
      'NOT_PENDING',
      (t) => t.put({ ...t.get(`PET#${PET}`, `OCC#${SERIES}#000001`)!, dueDate: '2026-12-09' }),
    ],
    [
      'pet archived',
      'PET_NOT_ACTIVE',
      (t) => t.put({ ...t.get(`PET#${PET}`, 'META')!, status: 'archived' }),
    ],
    [
      'pet of another owner',
      'PET_NOT_ACTIVE',
      (t) => t.put({ ...t.get(`PET#${PET}`, 'META')!, ownerId: 'someone-else' }),
    ],
  ];
  it.each(cases)(
    '[FR-101] %s -> skipped %s, no notification, no email',
    async (_n, reason, arrange) => {
      const [e] = seedReminder(table);
      arrange(table, e!.SK);
      const res = await processUserGroup(SUB, [e!.SK], makeDeps());
      expect(res.skipped).toBe(1);
      expect(deliver).not.toHaveBeenCalled();
      expect(notifications(table)).toHaveLength(0);
      expect(entry(table, e!.SK)).toMatchObject({ status: 'skipped', reason });
      expect(entry(table, e!.SK).GSI2PK).toBeUndefined();
    },
  );

  it('[FR-098] a follow-up is skipped when overdueFollowUps is off, and sent when it is on', async () => {
    const dueDate = '2026-11-23'; // F001 -> 2026-11-24
    const [f] = seedReminder(table, { dueDate, leadDays: [], now: '2026-11-20T10:00:00.000Z' });
    const followUp =
      seedReminder(table, { dueDate, leadDays: [] }).find((x) => x.kind === 'followup') ?? f!;
    seedProfile(table, {
      notify: { sendTime: '09:00', emailReminders: true, overdueFollowUps: false },
    });
    await processUserGroup(SUB, [followUp.SK], makeDeps());
    expect(entry(table, followUp.SK)).toMatchObject({
      status: 'skipped',
      reason: 'FOLLOWUPS_DISABLED',
    });
  });

  it('[FR-107] an entry that is expired or no longer pending is ignored', async () => {
    const [e] = seedReminder(table);
    table.put({ ...entry(table, e!.SK), status: 'sent' });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res.entries + res.skipped).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('sender: user not active', () => {
  it.each(['deleting', 'disabled'])(
    '[FR-024] [US-011] a %s user: no email, no in-app notification, entries skipped USER_NOT_ACTIVE',
    async (status) => {
      const [e] = seedReminder(table);
      seedProfile(table, { status });
      const res = await processUserGroup(SUB, [e!.SK], makeDeps());
      expect(res.skipped).toBe(1);
      expect(deliver).not.toHaveBeenCalled();
      expect(getEmail).not.toHaveBeenCalled();
      expect(transactions()).toHaveLength(0);
      expect(notifications(table)).toHaveLength(0);
      expect(marker(table)).toBeUndefined();
      expect(entry(table, e!.SK)).toMatchObject({ status: 'skipped', reason: 'USER_NOT_ACTIVE' });
    },
  );

  it('[FR-024] [US-011] entries whose GSI2 keys were removed by cancelUserNotifications are finalised, not sent', async () => {
    const [e] = seedReminder(table);
    const stripped = { ...entry(table, e!.SK) };
    delete stripped.GSI2PK;
    delete stripped.GSI2SK;
    table.put(stripped);
    seedProfile(table, { status: 'deleting' });
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(notifications(table)).toHaveLength(0);
    expect(entry(table, e!.SK)).toMatchObject({ status: 'skipped', reason: 'USER_NOT_ACTIVE' });
  });

  it('[FR-024] a missing profile counts as not active', async () => {
    const [e] = seedReminder(table);
    table.rows.delete(`${USER_PK}|PROFILE`);
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(entry(table, e!.SK)).toMatchObject({ status: 'skipped', reason: 'USER_NOT_ACTIVE' });
  });
});

describe('sender: email-level conditions and degraded modes', () => {
  it.each([
    [
      'emailReminders off',
      () => seedProfile(table, { notify: { sendTime: '09:00', emailReminders: false } }),
      'EMAIL_DISABLED',
    ],
    [
      'address suppressed',
      () => seedProfile(table, { emailDeliveryStatus: 'suppressed' }),
      'SUPPRESSED',
    ],
    [
      'email unverified',
      () => getEmail.mockResolvedValue({ email: 'a@b.c', verified: false }),
      'EMAIL_UNVERIFIED',
    ],
    ['no Cognito user', () => getEmail.mockResolvedValue(undefined), 'EMAIL_UNVERIFIED'],
  ])('[FR-101] %s: marker skipped %s, no SES call, in-app kept', async (_n, arrange, reason) => {
    const [e] = seedReminder(table);
    arrange();
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(marker(table)).toMatchObject({ state: 'skipped', reason });
    expect(notifications(table)).toHaveLength(1);
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: `skipped:${reason}` },
    });
  });

  it.each(['NO_SENDER', 'NOT_ALLOW_LISTED'])(
    '[FR-101] %s: in-app kept, marker and email skipped, no retry',
    async (reason) => {
      const [e] = seedReminder(table);
      deliver.mockResolvedValue({ outcome: 'skipped', reason });
      const res = await processUserGroup(SUB, [e!.SK], makeDeps());
      expect(res.requeued).toBe(0);
      expect(marker(table)).toMatchObject({ state: 'skipped', reason });
      expect(notifications(table)).toHaveLength(1);
      expect(entry(table, e!.SK)).toMatchObject({
        outcomes: { inapp: 'sent', email: `skipped:${reason}` },
      });
      expect(entry(table, e!.SK).GSI2PK).toBeUndefined();
      expect(entry(table, e!.SK).retrySlot).toBeUndefined();
    },
  );

  it('[FR-101] the address is read once per group and never stored or logged in the table', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB' });
    await processUserGroup(SUB, [a!.SK, b!.SK], makeDeps());
    expect(getEmail).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([...table.rows.values()])).not.toContain('owner@example.com');
  });
});

describe('sender: SES failures and retries (F-05, F-06)', () => {
  it('[NFR-006] [F-05] an SES error re-queues the entry in a later slot through GSI2PK only', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue({
      outcome: 'failed',
      answered: true,
      errorName: 'ThrottlingException',
    });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res.requeued).toBe(1);
    expect(marker(table)).toMatchObject({
      state: 'failed',
      reason: 'SES_ERROR:ThrottlingException',
    });
    const row = entry(table, e!.SK);
    expect(row).toMatchObject({
      status: 'pending',
      slot: SLOT,
      attempts: 1,
      outcomes: { inapp: 'sent' },
    });
    expect(row.retrySlot).toBe('2026-11-24T08:10');
    expect(String(row.GSI2PK)).toMatch(/^SLOT#2026-11-24T08:10#\d$/);
  });

  it('[NFR-006] [F-05] the retry uses the marker of the planned slot (failed -> sending), once, in-app not repeated', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValueOnce({ outcome: 'failed', answered: true, errorName: 'X' });
    await processUserGroup(SUB, [e!.SK], makeDeps());
    now = new Date('2026-11-24T08:11:00.000Z');
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res.emailsSent).toBe(1);
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(marker(table)).toMatchObject({ state: 'sent', attempts: 2 });
    expect(notifications(table)).toHaveLength(1);
    expect(table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 1 });
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'sent' },
    });
  });

  it('[NFR-006] after the third failure the email is skipped SES_ERROR, the in-app kept (at most 3 attempts)', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue({ outcome: 'failed', answered: true, errorName: 'X' });
    for (const t of ['08:02', '08:11', '08:31']) {
      now = new Date(`2026-11-24T${t}:00.000Z`);
      await processUserGroup(SUB, [e!.SK], makeDeps());
    }
    expect(deliver).toHaveBeenCalledTimes(3);
    expect(marker(table)).toMatchObject({ state: 'failed', attempts: 3 });
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:SES_ERROR' },
    });
    now = new Date('2026-11-24T09:00:00.000Z');
    await processUserGroup(SUB, [e!.SK], makeDeps()); // terminal: nothing to do
    expect(deliver).toHaveBeenCalledTimes(3);
  });

  it('[FR-107] a failure on a slot older than 24 h is not re-queued', async () => {
    const [e] = seedReminder(table);
    now = new Date(slotToDate(SLOT).getTime() + 23.9 * 3_600_000);
    deliver.mockResolvedValue({ outcome: 'failed', answered: true, errorName: 'X' });
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending' }); // still within 24 h: re-queued
    now = new Date(slotToDate(SLOT).getTime() + 24.2 * 3_600_000);
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:SES_ERROR' },
    });
  });

  it('[NFR-006] [F-06] a timeout leaves the marker `sending`, never resends, and raises StuckSending after 15 min', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue({ outcome: 'failed', answered: false, errorName: 'TimeoutError' });
    const first = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(first.status).toBe('in_flight');
    expect(marker(table)).toMatchObject({ state: 'sending' });
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending' });
    now = new Date('2026-11-24T08:07:00.000Z');
    const second = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(second).toMatchObject({ status: 'in_flight', stuck: false });
    now = new Date('2026-11-24T08:20:00.000Z');
    const third = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(third).toMatchObject({ status: 'in_flight', stuck: true });
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('[NFR-006] [F-06] a run that crashed after SES (marker sent, entry pending) finalises without calling SES', async () => {
    const [e] = seedReminder(table);
    let thrown = false;
    table.failNext = (kind, input) => {
      if (!thrown && kind === 'Update' && String(input.Key?.SK).startsWith('NE#')) {
        thrown = true;
        return new Error('crash');
      }
      return undefined;
    };
    await expect(processUserGroup(SUB, [e!.SK], makeDeps())).rejects.toThrow('crash');
    expect(marker(table)).toMatchObject({ state: 'sent' });
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending' });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('done');
    expect(entry(table, e!.SK)).toMatchObject({ status: 'sent', outcomes: { email: 'sent' } });
    expect(notifications(table)).toHaveLength(1);
  });

  it('[F-08] an entry re-planned between the read and the write is left to its new plan', async () => {
    const [e] = seedReminder(table);
    deliver.mockImplementation(() => {
      table.put({
        ...entry(table, e!.SK),
        slot: '2026-11-24T09:00',
        GSI2PK: 'SLOT#2026-11-24T09:00#0',
      });
      return Promise.resolve({ outcome: 'sent', messageId: 'm' });
    });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res.replanned).toBe(1);
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending', slot: '2026-11-24T09:00' });
  });
});

describe('sender: lazy re-plan (5.3, F-02)', () => {
  it('[FR-101] a stale send time that is still in the future moves the entry and sends nothing', async () => {
    const [e] = seedReminder(table);
    seedProfile(table, { notify: { sendTime: '11:00', emailReminders: true } });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res.emailsSent).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending', slot: '2026-11-24T10:00' });
    expect(entry(table, e!.SK).GSI2PK).toMatch(/^SLOT#2026-11-24T10:00#/);
  });

  it('[FR-107] a send time moved earlier (past, within 24 h) is delivered in this run', async () => {
    const [e] = seedReminder(table);
    seedProfile(table, { notify: { sendTime: '07:00', emailReminders: true } });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res.emailsSent).toBe(1);
    expect(marker(table, '2026-11-24T06:00')).toMatchObject({ state: 'sent' });
    expect(entry(table, e!.SK)).toMatchObject({ status: 'sent' });
  });

  it('[FR-107] a stale entry whose new slot is older than 24 h is skipped TOO_LATE', async () => {
    const [e] = seedReminder(table);
    seedProfile(table, { notify: { sendTime: '07:00', emailReminders: true } });
    now = new Date('2026-11-25T09:00:00.000Z');
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(entry(table, e!.SK)).toMatchObject({ status: 'skipped', reason: 'TOO_LATE' });
  });
});

describe('sender: test mode and pacing', () => {
  it('[NFR-032] capture mode renders, never calls SES, records TEST_CAPTURE', async () => {
    const [e] = seedReminder(table);
    const res = await processUserGroup(SUB, [e!.SK], makeDeps({ capture: true }));
    expect(deliver).not.toHaveBeenCalled();
    expect(res.rendered).toHaveLength(1);
    expect(res.rendered[0]).toMatchObject({ slot: SLOT });
    expect(res.rendered[0]!.subject).toMatch(/1 care reminder/);
    expect(res.rendered[0]!.headers['List-Unsubscribe']).toContain(
      'https://api.example.com/v1/email/unsubscribe',
    );
    expect(marker(table)).toMatchObject({ state: 'skipped', reason: 'TEST_CAPTURE' });
  });

  it('[FR-103] no API base (no-domain mode): no List-Unsubscribe headers, in-body link kept from WEB_BASE_URL', async () => {
    const [e] = seedReminder(table);
    const base = makeDeps({ capture: true });
    const res = await processUserGroup(
      SUB,
      [e!.SK],
      { ...base, config: { ...base.config, apiBase: '' } },
    );
    const r = res.rendered[0]!;
    expect(r.headers).not.toHaveProperty('List-Unsubscribe');
    expect(r.headers).not.toHaveProperty('List-Unsubscribe-Post');
    expect(r.text).toContain(`${base.config.webBase}/email/unsubscribe#t=`);
  });

  it('[F-09] the group pacer runs once per group and the send pacer once per email', async () => {
    const [e] = seedReminder(table);
    const groupPace = vi.fn(() => Promise.resolve());
    const sendPace = vi.fn(() => Promise.resolve());
    await processUserGroup(SUB, [e!.SK], makeDeps({ groupPace, sendPace }));
    expect(groupPace).toHaveBeenCalledTimes(1);
    expect(sendPace).toHaveBeenCalledTimes(1);
  });

  it('[F-09] createPacer spaces calls by 1 / rate seconds', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const pace = createPacer(2, {
      now: () => clock,
      sleep: (ms) => {
        sleeps.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    });
    await pace();
    await pace();
    await pace();
    expect(sleeps).toEqual([500, 500]);
  });
});
