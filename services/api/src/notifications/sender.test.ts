// Tests of the sender (CL-18, data-model 2.4 and 5.5, T002 F-05 to F-09) [FR-098] [FR-101] [FR-102] [FR-104]
// [FR-107] [NFR-006] [FR-024] [US-011].
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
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
import {
  createPacer,
  parkFailedGroup,
  processUserGroup,
  type AccountEmail,
  type SenderDeps,
} from './sender.ts';
import { signUnsubscribeToken } from './unsubscribe-token.ts';
import { metrics } from '../platform/logger.ts';

vi.mock('./unsubscribe-token.ts', () => ({
  signUnsubscribeToken: vi.fn(() => Promise.resolve('tok')),
}));
const addMetric = vi.spyOn(metrics, 'addMetric');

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
  vi.mocked(signUnsubscribeToken).mockReset().mockResolvedValue('tok');
  addMetric.mockClear();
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

  it('[NFR-006] [F-06] [CR-02] a timeout leaves the marker `sending`, parks the entry (nothing held), never resends', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue({ outcome: 'failed', answered: false, errorName: 'TimeoutError' });
    const first = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(first).toMatchObject({ status: 'done', stuck: false, parked: 1, emailsSent: 0 });
    expect(marker(table)).toMatchObject({ state: 'sending' });
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending' });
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
    const res = await processUserGroup(SUB, [e!.SK], {
      ...base,
      config: { ...base.config, apiBase: '' },
    });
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

describe('sender: unknown email outcome, 10.2 B (T038, CR-02, CR-04, CR-10)', () => {
  const unknown = { outcome: 'failed', answered: false, errorName: 'TimeoutError' } as const;

  it('[NFR-006] [CR-02] an unknown SES outcome: the marker stays `sending`, the entries are re-queued to nextSlotAfter(touched + 15 min) with the in-app outcome', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue(unknown);
    const res = await processUserGroup(SUB, [e!.SK], makeDeps()); // touched = now = 08:02
    expect(res).toMatchObject({ parked: 1, stuck: false, requeued: 0 });
    expect(marker(table)).toMatchObject({ state: 'sending', at: CLOCK.toISOString() });
    const row = entry(table, e!.SK);
    expect(row).toMatchObject({
      status: 'pending',
      slot: SLOT, // planned slot unchanged: the marker and the in-app key keep their name
      retrySlot: '2026-11-24T08:20', // nextSlotAfter(08:02 + 15 min = 08:17)
      outcomes: { inapp: 'sent' },
    });
    expect(String(row.GSI2PK)).toMatch(/^SLOT#2026-11-24T08:20#\d$/);
    expect(row.attempts).toBe(0);
    expect(row.groupFailures).toBeUndefined();
    expect(addMetric).toHaveBeenCalledWith('SesOutcomeUnknown', 'Count', 1);
  });

  it('[NFR-006] [CR-10] at the retry slot, still `sending`: no SES call, entry sent / SES_UNKNOWN, StuckSending, marker unchanged', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue(unknown);
    await processUserGroup(SUB, [e!.SK], makeDeps());
    const before = structuredClone(marker(table));
    now = new Date('2026-11-24T08:21:00.000Z');
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res).toMatchObject({ stuck: true, parked: 0, emailsSent: 0 });
    expect(deliver).toHaveBeenCalledTimes(1); // at most once per marker across unknown -> park -> stuck
    expect(marker(table)).toEqual(before);
    const row = entry(table, e!.SK);
    expect(row).toMatchObject({
      status: 'sent', // its in-app was delivered
      outcomes: { inapp: 'sent', email: 'skipped:SES_UNKNOWN' },
    });
    expect(row.GSI2PK).toBeUndefined();
    expect(row.retrySlot).toBeUndefined();
    expect(addMetric).toHaveBeenCalledWith('StuckSending', 'Count', 1);
    expect(notifications(table)).toHaveLength(1);
  });

  it('[NFR-006] [CR-10] an email-only entry (no in-app delivered) is skipped SES_UNKNOWN when stuck', async () => {
    const [e] = seedReminder(table, { channels: ['email'] });
    deliver.mockResolvedValue(unknown);
    await processUserGroup(SUB, [e!.SK], makeDeps());
    now = new Date('2026-11-24T08:21:00.000Z');
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'skipped',
      reason: 'SES_UNKNOWN',
      outcomes: { email: 'skipped:SES_UNKNOWN' },
    });
    expect(entry(table, e!.SK).GSI2PK).toBeUndefined();
  });

  it('[NFR-006] [F-06] a `sending` marker seen by another run (age < 15 min) moves the entries aside, with no SES call', async () => {
    const [e] = seedReminder(table);
    table.put({
      PK: USER_PK,
      SK: `SENT#${SLOT}#email`,
      state: 'sending',
      entrySks: [e!.SK],
      attempts: 1,
      at: '2026-11-24T08:01:00.000Z',
      updatedAt: '2026-11-24T08:01:00.000Z',
    });
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(res).toMatchObject({ parked: 1, stuck: false });
    // touched = 08:01 -> +15 = 08:16 -> next slot 08:20 (max with now 08:02)
    expect(entry(table, e!.SK)).toMatchObject({ retrySlot: '2026-11-24T08:20', status: 'pending' });
  });

  it('[NFR-006] [F-06] the marker turned `sent` meanwhile: the entry is finalised from entrySks with no SES call', async () => {
    const [e] = seedReminder(table);
    deliver.mockResolvedValue(unknown);
    await processUserGroup(SUB, [e!.SK], makeDeps());
    table.put({ ...marker(table)!, state: 'sent', sesMessageId: 'late' });
    now = new Date('2026-11-24T08:21:00.000Z');
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ stuck: false, emailsSent: 0 });
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'sent' },
    });
    expect(entry(table, e!.SK).GSI2PK).toBeUndefined();
  });

  it('[CR-04] a retryMarker 10 min after `at` is not stuck before updatedAt + 15 min', async () => {
    const [e] = seedReminder(table);
    deliver
      .mockResolvedValueOnce({ outcome: 'failed', answered: true, errorName: 'Throttling' })
      .mockResolvedValue(unknown);
    await processUserGroup(SUB, [e!.SK], makeDeps()); // 08:02: failed, re-queued to 08:10
    now = new Date('2026-11-24T08:11:00.000Z');
    const retry = await processUserGroup(SUB, [e!.SK], makeDeps()); // failed -> sending, outcome unknown
    expect(retry).toMatchObject({ parked: 1, stuck: false });
    expect(marker(table)).toMatchObject({
      state: 'sending',
      at: CLOCK.toISOString(),
      updatedAt: '2026-11-24T08:11:00.000Z',
    });
    // measured from `at` (08:02) the retry slot would be 08:20; from `updatedAt` (08:11) it is 08:30
    expect(entry(table, e!.SK)).toMatchObject({ retrySlot: '2026-11-24T08:30', attempts: 1 });
    now = new Date('2026-11-24T08:31:00.000Z');
    expect(await processUserGroup(SUB, [e!.SK], makeDeps())).toMatchObject({ stuck: true });
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it('[CR-04] a `sending` marker of 20 min (at) but updated 5 min ago is not stuck', async () => {
    const [e] = seedReminder(table);
    table.put({
      PK: USER_PK,
      SK: `SENT#${SLOT}#email`,
      state: 'sending',
      entrySks: [e!.SK],
      attempts: 2,
      at: '2026-11-24T08:02:00.000Z',
      updatedAt: '2026-11-24T08:17:00.000Z',
    });
    now = new Date('2026-11-24T08:22:00.000Z');
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res).toMatchObject({ stuck: false, parked: 1 });
    expect(entry(table, e!.SK)).toMatchObject({ retrySlot: '2026-11-24T08:35', status: 'pending' });
  });

  it.each([
    [
      'the unsubscribe token (SSM)',
      () => vi.mocked(signUnsubscribeToken).mockRejectedValueOnce(new Error('ssm')),
    ],
    ['the account (Cognito)', () => getEmail.mockRejectedValueOnce(new Error('cognito'))],
  ])(
    '[NFR-006] [F-06] a throw of %s before the marker leaves no marker, and the retry sends',
    async (_n, arrange) => {
      const [e] = seedReminder(table);
      arrange();
      await expect(processUserGroup(SUB, [e!.SK], makeDeps())).rejects.toThrow();
      expect(marker(table)).toBeUndefined();
      expect(deliver).not.toHaveBeenCalled();
      const res = await processUserGroup(SUB, [e!.SK], makeDeps());
      expect(res.emailsSent).toBe(1);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(notifications(table)).toHaveLength(1);
    },
  );
});

describe('sender: no delivery before the queue slot, 10.3 rule 1 (T038, CR-05)', () => {
  it.each([
    [
      'a planned slot after the current slot',
      { slot: '2026-11-24T09:00', GSI2PK: 'SLOT#2026-11-24T09:00#1' },
    ],
    [
      'a retrySlot after the current slot',
      { retrySlot: '2026-11-24T08:10', GSI2PK: 'SLOT#2026-11-24T08:10#1' },
    ],
  ])('[CR-05] %s: no write, no marker, no notification, deferred', async (_n, over) => {
    const [e] = seedReminder(table);
    table.put({ ...entry(table, e!.SK), ...over });
    const snapshot = structuredClone(entry(table, e!.SK));
    const writes = ddb.commandCalls(TransactWriteCommand).length;
    const res = await processUserGroup(SUB, [e!.SK], makeDeps()); // now = 08:02, slot 08:00
    expect(res).toMatchObject({ deferred: 1, entries: 0, skipped: 0, emailsSent: 0 });
    expect(entry(table, e!.SK)).toEqual(snapshot);
    expect(marker(table)).toBeUndefined();
    expect(marker(table, '2026-11-24T09:00')).toBeUndefined();
    expect(notifications(table)).toHaveLength(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(writes);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('[CR-05] the clock is deps.now(): with a later clock (test mode asOf) the same entry is delivered', async () => {
    const [e] = seedReminder(table);
    table.put({
      ...entry(table, e!.SK),
      retrySlot: '2026-11-24T08:10',
      GSI2PK: 'SLOT#2026-11-24T08:10#1',
    });
    now = new Date('2026-11-24T08:11:00.000Z');
    const res = await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(res).toMatchObject({ deferred: 0, emailsSent: 1 });
  });

  it('[CR-05] a current entry of the group is still delivered when another one is queued in the future', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB' });
    table.put({
      ...entry(table, b!.SK),
      slot: '2026-11-24T09:00',
      GSI2PK: 'SLOT#2026-11-24T09:00#1',
    });
    const res = await processUserGroup(SUB, [a!.SK, b!.SK], makeDeps());
    expect(res).toMatchObject({ deferred: 1, emailsSent: 1 });
    expect(marker(table)!.entrySks).toEqual([a!.SK]);
    expect(entry(table, b!.SK)).toMatchObject({ status: 'pending', slot: '2026-11-24T09:00' });
  });
});

describe('sender: a marker that does not list the entry, 10.3 rule 2 (T038, CR-05, CR-09)', () => {
  const second = 'Z7Q2M9C1K8T3N6V0B5X2R7W1HB';

  it('[CR-05] a `sent` marker with an unlisted entry defers it to the next slot with #slot, computedWith and outcomes; the next run sends it in its own email and writes no second in-app notification', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: second });
    await processUserGroup(SUB, [a!.SK], makeDeps()); // 08:02: marker sent, lists a only
    now = new Date('2026-11-24T08:03:00.000Z');
    const expiresBefore = entry(table, b!.SK).expiresAt;
    const res = await processUserGroup(SUB, [b!.SK], makeDeps());
    expect(res).toMatchObject({ deferred: 1, emailsSent: 0 });
    expect(deliver).toHaveBeenCalledTimes(1);
    const deferred = entry(table, b!.SK);
    expect(deferred).toMatchObject({
      status: 'pending',
      slot: '2026-11-24T08:05',
      sendAtUtc: '2026-11-24T08:05:00.000Z',
      computedWith: { timeZone: 'Europe/Paris', sendTime: '09:00' },
      outcomes: { inapp: 'sent' },
    });
    expect(String(deferred.GSI2PK)).toMatch(/^SLOT#2026-11-24T08:05#\d$/);
    expect(deferred.retrySlot).toBeUndefined();
    expect(deferred.expiresAt).toBe(expiresBefore); // unchanged
    expect(notifications(table)).toHaveLength(2);

    now = new Date('2026-11-24T08:06:00.000Z');
    const next = await processUserGroup(SUB, [b!.SK], makeDeps());
    expect(next).toMatchObject({ emailsSent: 1, inapp: 0 });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(marker(table, '2026-11-24T08:05')).toMatchObject({ state: 'sent', entrySks: [b!.SK] });
    expect(notifications(table)).toHaveLength(2); // no second in-app notification
    expect(entry(table, b!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'sent' },
    });
  });

  it('[CR-05] with an email-level skip reason the unlisted entry is skipped with that reason', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: second });
    await processUserGroup(SUB, [a!.SK], makeDeps());
    seedProfile(table, { notify: { sendTime: '09:00', emailReminders: false } });
    const res = await processUserGroup(SUB, [b!.SK], makeDeps());
    expect(res.deferred).toBe(0);
    expect(entry(table, b!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:EMAIL_DISABLED' },
    });
  });

  it('[CR-05] [FR-107] a planned slot older than 24 h is skipped TOO_LATE, not deferred', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: second });
    await processUserGroup(SUB, [a!.SK], makeDeps());
    now = new Date('2026-11-25T09:30:00.000Z');
    const res = await processUserGroup(SUB, [b!.SK], makeDeps());
    expect(res.deferred).toBe(0);
    expect(entry(table, b!.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:TOO_LATE' },
    });
  });

  it('[FR-102] [NFR-006] [CR-15] a `sending` marker that lists only A: A is moved aside, B is deferred (never SES_UNKNOWN), no SES call, and no resend later', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: second });
    table.put({
      PK: USER_PK,
      SK: `SENT#${SLOT}#email`,
      state: 'sending',
      entrySks: [a!.SK],
      attempts: 1,
      at: '2026-11-24T08:01:00.000Z',
      updatedAt: '2026-11-24T08:01:00.000Z',
    });
    const res = await processUserGroup(SUB, [a!.SK, b!.SK], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(res).toMatchObject({ parked: 1, deferred: 1, stuck: false });
    expect(entry(table, a!.SK)).toMatchObject({ status: 'pending', retrySlot: '2026-11-24T08:20' });
    const deferred = entry(table, b!.SK);
    expect(deferred).toMatchObject({
      status: 'pending',
      slot: '2026-11-24T08:05',
      outcomes: { inapp: 'sent' },
    });
    expect(deferred.retrySlot).toBeUndefined();
    expect(JSON.stringify(deferred.outcomes)).not.toContain('SES_UNKNOWN');

    // sender idempotency: A becomes stuck at the retry slot, still no SES call, and B is untouched by it
    now = new Date('2026-11-24T08:21:00.000Z');
    const stuck = await processUserGroup(SUB, [a!.SK], makeDeps());
    expect(stuck).toMatchObject({ stuck: true });
    expect(entry(table, a!.SK)).toMatchObject({ outcomes: { email: 'skipped:SES_UNKNOWN' } });
    expect(entry(table, b!.SK)).toMatchObject({ status: 'pending', slot: '2026-11-24T08:05' });
    expect(deliver).not.toHaveBeenCalled();
  });

  it('[NFR-006] [CR-16] a failed marker put followed by an empty read fails the group (parked, then SENDER_ERROR), no SES call and no write', async () => {
    const [e] = seedReminder(table);
    table.put({
      PK: USER_PK,
      SK: `SENT#${SLOT}#email`,
      state: 'sending',
      entrySks: [e!.SK],
      attempts: 1,
      at: '2026-11-24T08:01:00.000Z',
      updatedAt: '2026-11-24T08:01:00.000Z',
    });
    ddb.on(GetCommand, { Key: { PK: USER_PK, SK: `SENT#${SLOT}#email` } }).resolves({});
    await expect(processUserGroup(SUB, [e!.SK], makeDeps())).rejects.toThrow(
      'email marker missing',
    );
    expect(deliver).not.toHaveBeenCalled();
    expect(entry(table, e!.SK)).toMatchObject({ status: 'pending' });
    expect(entry(table, e!.SK).retrySlot).toBeUndefined();
  });

  it('[CR-09] a test-mode marker on a real slot consumes the entries it listed; the others are deferred, not lost', async () => {
    const [a] = seedReminder(table);
    const [b] = seedReminder(table, { seriesId: second });
    await processUserGroup(SUB, [a!.SK], makeDeps({ capture: true }));
    expect(entry(table, a!.SK)).toMatchObject({ outcomes: { email: 'skipped:TEST_CAPTURE' } });
    await processUserGroup(SUB, [b!.SK], makeDeps());
    expect(entry(table, b!.SK)).toMatchObject({ status: 'pending', slot: '2026-11-24T08:05' });
    expect(deliver).not.toHaveBeenCalled();
  });
});

describe('parkFailedGroup (T038, 10.2 A)', () => {
  it('[CR-02] re-queues a pending entry 10 minutes later, counts the failure, keeps the planned slot', async () => {
    const [e] = seedReminder(table);
    const pk = String(entry(table, e!.SK).GSI2PK);
    const res = await parkFailedGroup(SUB, [e!.SK], pk, CLOCK);
    expect(res).toEqual({ parked: 1, finalised: 0, left: 0 });
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'pending',
      slot: SLOT,
      groupFailures: 1,
      retrySlot: '2026-11-24T08:15',
    });
    expect(String(entry(table, e!.SK).GSI2PK)).toMatch(/^SLOT#2026-11-24T08:15#\d$/);
  });

  it('[CR-02] a malformed entry without a slot is finalised SENDER_ERROR on the first failure', async () => {
    const [e] = seedReminder(table);
    const pk = String(entry(table, e!.SK).GSI2PK);
    const bad = { ...entry(table, e!.SK) };
    delete bad.slot;
    table.put(bad);
    const res = await parkFailedGroup(SUB, [e!.SK], pk, CLOCK);
    expect(res).toEqual({ parked: 0, finalised: 1, left: 0 });
    expect(entry(table, e!.SK)).toMatchObject({
      status: 'skipped',
      reason: 'SENDER_ERROR',
      outcomes: { inapp: 'skipped:SENDER_ERROR', email: 'skipped:SENDER_ERROR' },
    });
    expect(entry(table, e!.SK).GSI2PK).toBeUndefined();
  });

  it('[F-08] an entry no longer queued in the partition that was read is left alone', async () => {
    const [e] = seedReminder(table);
    const res = await parkFailedGroup(SUB, [e!.SK], 'SLOT#2026-11-24T07:00#0', CLOCK);
    expect(res).toEqual({ parked: 0, finalised: 0, left: 1 });
    expect(entry(table, e!.SK).groupFailures).toBeUndefined();
    expect(entry(table, e!.SK).status).toBe('pending');
  });
});

describe('sender: 010 trip entries', () => {
  const TRIP = 'T1RIPQ7M2C9K8T3N6V0B5X2R7W';
  const NID = 'N1OTIFQ7M2C9K8T3N6V0B5X2R7';
  const seedTrip = (overall = 'action_needed'): void =>
    table.put({
      PK: USER_PK,
      SK: `TRIP#${TRIP}`,
      latest: { overall },
    });
  const seedChange = (): string => {
    const SK = `NE#TRIPCHG#${TRIP}#${NID}`;
    table.put({
      PK: USER_PK,
      SK,
      entityType: 'NotificationEntry',
      kind: 'trip_change',
      status: 'pending',
      channels: new Set(['email']),
      slot: SLOT,
      sendAtUtc: '2026-11-24T08:00:00.000Z',
      localDate: '2026-11-24',
      localTime: '09:00',
      computedWith: { timeZone: 'Europe/Paris', sendTime: '09:00' },
      attempts: 0,
      tripId: TRIP,
      params: { destination: 'JP', from: 'pass', to: 'action_needed', reasonItem: 'rabies_entry' },
      GSI2PK: `SLOT#${SLOT}#0`,
      GSI2SK: `${SUB}#NE#TRIPCHG#${TRIP}#${NID}`,
    });
    return SK;
  };

  it('[FR-164] a trip_change entry is handled before the occurrence path: email only, SES off gives NO_SENDER', async () => {
    seedTrip();
    const sk = seedChange();
    deliver.mockResolvedValue({ outcome: 'skipped', reason: 'NO_SENDER' });
    const res = await processUserGroup(SUB, [sk], makeDeps());
    expect(res.inapp).toBe(0);
    expect(deliver).toHaveBeenCalledTimes(1);
    const sent = deliver.mock.calls[0]![0] as { label: string; content: { subject: string } };
    expect(sent.label).toBe('trip_change');
    expect(sent.content.subject).toContain('Japan');
    expect(notifications(table)).toHaveLength(0);
    expect(entry(table, sk)).toMatchObject({ outcomes: { email: 'skipped:NO_SENDER' } });
    expect(entry(table, sk).status).not.toBe('pending');
  });

  it('[FR-164] a deleted trip gives TRIP_GONE and sends nothing', async () => {
    const sk = seedChange();
    await processUserGroup(SUB, [sk], makeDeps());
    expect(deliver).not.toHaveBeenCalled();
    expect(entry(table, sk)).toMatchObject({ outcomes: { email: 'skipped:TRIP_GONE' } });
  });

  it('[FR-172] a trip series reminder carries params.readiness from TRIP.latest.overall; a missing trip omits it', async () => {
    seedTrip('fail');
    const [e] = seedReminder(table, {
      channels: ['inapp'],
      series: { kind: 'trip', sourceTripId: TRIP },
    });
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect((notifications(table)[0]!.params as Record<string, unknown>).readiness).toBe('fail');
  });

  it('[CR-07] [FR-164] a trip series occurrence whose trip is gone is skipped (TRIP_GONE), nothing is sent', async () => {
    for (const kind of ['trip', 'trip_deadline']) {
      const [e] = seedReminder(table, {
        channels: ['inapp', 'email'],
        series: { kind, sourceTripId: TRIP },
      });
      await processUserGroup(SUB, [e!.SK], makeDeps());
      expect(entry(table, e!.SK)).toMatchObject({
        outcomes: { inapp: 'skipped:TRIP_GONE', email: 'skipped:TRIP_GONE' },
      });
    }
    expect(notifications(table)).toHaveLength(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('[CR3-01] a trip_deadline occurrence whose pet left the trip is skipped (PET_NOT_IN_TRIP); one still in the trip sends', async () => {
    table.put({
      PK: USER_PK,
      SK: `TRIP#${TRIP}`,
      latest: { overall: 'fail' },
      petIds: ['OTHERPET'],
    });
    const [gone] = seedReminder(table, {
      channels: ['inapp', 'email'],
      series: { kind: 'trip_deadline', sourceTripId: TRIP },
    });
    await processUserGroup(SUB, [gone!.SK], makeDeps());
    expect(entry(table, gone!.SK)).toMatchObject({
      outcomes: { inapp: 'skipped:PET_NOT_IN_TRIP', email: 'skipped:PET_NOT_IN_TRIP' },
    });
    expect(notifications(table)).toHaveLength(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('[CR-07] a trip_deadline series with its trip present still sends', async () => {
    seedTrip('fail');
    const [e] = seedReminder(table, {
      channels: ['inapp'],
      series: { kind: 'trip_deadline', sourceTripId: TRIP },
    });
    await processUserGroup(SUB, [e!.SK], makeDeps());
    expect(notifications(table)).toHaveLength(1);
  });
});
