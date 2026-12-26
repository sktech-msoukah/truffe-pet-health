// Dose pipeline depth suite [US-027] [FR-071] [FR-072] [FR-073] [NFR-006] [NFR-023] (CL-09; T002 A3, A4, A8): the real
// materialiser, re-plan and sender over one in-memory table; only the dose-chain hook is a spy.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../platform/logger.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { DOSE_SERIES } from '../../reminders/test-helpers.ts';
import { buildEntryItems, doseSendOf, replanUser } from '../materialise.ts';
import {
  CLOCK,
  PET,
  SLOT,
  SUB,
  entry,
  marker,
  notifications,
  seedDose,
  seedProfile,
} from '../scenario.ts';
import {
  processUserGroup,
  registerDoseChain,
  resetDoseChain,
  type DoseChainHook,
} from '../sender.ts';
import { resetWorld, senderDeps, type World } from './harness.ts';

vi.mock('../unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
const hook = vi.fn<DoseChainHook>();

beforeEach(() => {
  world = resetWorld(ddb, { timeZone: 'Europe/Paris', sendTime: '09:00' });
  world.clock.now = CLOCK;
  hook.mockReset().mockResolvedValue({ outcome: 'advanced', nextSeq: 2 });
  registerDoseChain(hook);
});
afterEach(() => {
  resetDoseChain();
  expectAllCommandsSafe(ddb);
});

const run = (sk: string) => processUserGroup(SUB, [sk], senderDeps(world));
const REF = { petId: PET, seriesId: DOSE_SERIES, seq: 1 };

describe('dose entries (materialise)', () => {
  it('[FR-071] [FR-072] the dose branch yields the single L000 entry with the course channels, no follow-ups', () => {
    const table = world.table;
    const e = seedDose(table, { series: { channels: new Set(['inapp', 'email']) } });
    expect(e.SK).toMatch(/#L000$/);
    expect([...(e.channels as Set<string>)].sort()).toEqual(['email', 'inapp']);
    expect(e).toMatchObject({
      kind: 'reminder',
      slot: SLOT,
      localTime: '09:00',
      status: 'pending',
    });
    const all = table.all('NE#');
    expect(all).toHaveLength(1);
  });

  it('[FR-071] the dose branch needs its series', () => {
    expect(() =>
      buildEntryItems({
        sub: SUB,
        ...REF,
        occurrence: { dueDate: '2026-11-24', dueTime: '09:00' },
        leadDays: [0],
        channels: ['inapp'],
        profile: { timeZone: 'Europe/Paris', sendTime: '09:00' },
        now: CLOCK,
        seriesKind: 'dose',
      }),
    ).toThrow(RangeError);
  });

  it('[NFR-023] [FR-071] two doses in the same slot of a spring-forward gap stay strictly ordered (A3)', () => {
    const table = world.table;
    const schedule = { kind: 'times' as const, times: ['02:01', '02:03'] };
    seedDose(table, {
      seq: 2,
      dueDate: '2027-03-28',
      dueTime: '02:03',
      series: {
        anchorDate: '2027-03-28',
        courseStart: '2027-03-28',
        courseEnd: '2027-03-28',
        doseSchedule: schedule,
      },
    });
    const [e] = table.all('NE#');
    // both doses fall at 03:0x CEST = 01:0x UTC, the same 5-minute slot: dose 2 is pushed one slot later
    expect(e).toMatchObject({ slot: '2027-03-28T01:05', localTime: '02:03' });
    expect(String(e!.GSI2PK)).toContain('2027-03-28T01:05');
  });

  it('[NFR-023] doseSendOf answers the builder slot even when it is already past', () => {
    const series = seedDoseSeries();
    const send = doseSendOf(SUB, series, 1, { timeZone: 'Europe/Paris', sendTime: '09:00' });
    expect(send).toMatchObject({ slot: SLOT, sendAtUtc: '2026-11-24T08:00:00.000Z' });
    expect(doseSendOf(SUB, series, 99, { timeZone: 'Europe/Paris', sendTime: '09:00' })).toBeNull();
  });
});

const seedDoseSeries = () => {
  seedDose(world.table);
  return world.table.get(`PET#${PET}`, `RSER#${DOSE_SERIES}`)!;
};

describe('dose delivery (sender)', () => {
  it('[FR-072] [FR-071] an in-app dose: its own title key, dosage verbatim, no email, the chain advances once', async () => {
    const e = seedDose(world.table);
    const res = await run(e.SK);
    expect(res).toMatchObject({ inapp: 1, emailsSent: 0 });
    expect(world.deliver).not.toHaveBeenCalled();
    const [n] = notifications(world.table);
    expect(n).toMatchObject({
      type: 'reminder',
      titleKey: 'notifications.dose.due',
      params: {
        title: 'Amoxicilline',
        petName: 'Rex',
        dueDate: '2026-11-24',
        dueTime: '09:00',
        dosageText: '  1 comprimé matin et soir\n',
      },
    });
    expect((n!.params as Record<string, unknown>).leadDays).toBeUndefined();
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'sent' });
    expect(hook).toHaveBeenCalledTimes(1);
    expect(hook).toHaveBeenCalledWith({ sub: SUB, ...REF, now: CLOCK });
  });

  it('[FR-072] [US-027] email off: the in-app notification is created, no email is planned, the chain advances', async () => {
    seedProfile(world.table, {
      notify: { sendTime: '09:00', emailReminders: false },
    });
    const e = seedDose(world.table, { series: { channels: new Set(['inapp', 'email']) } });
    await run(e.SK);
    expect(notifications(world.table)).toHaveLength(1);
    expect(world.deliver).not.toHaveBeenCalled();
    expect(entry(world.table, e.SK)).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:EMAIL_DISABLED' },
    });
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('[FR-072] [M-2] emails turned off on the course just before the entry is sent: the in-app notification only, no email', async () => {
    // the entry was planned with email; the series (edited since) has `inapp` only
    const e = seedDose(world.table, {
      series: { channels: new Set(['inapp']) },
      entry: { channels: new Set(['inapp', 'email']) },
    });
    await run(e.SK);
    expect(world.deliver).not.toHaveBeenCalled();
    expect(notifications(world.table)).toHaveLength(1);
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'sent' });
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('[FR-072] [NFR-006] a dose email carries the dosage verbatim and DISC-5', async () => {
    const e = seedDose(world.table, {
      series: {
        channels: new Set(['inapp', 'email']),
        dosageText: '1/2 <comprimé> & demi',
      },
    });
    seedProfile(world.table, { language: 'fr' });
    await run(e.SK);
    expect(world.deliver).toHaveBeenCalledTimes(1);
    const call = world.deliver.mock.calls[0]![0] as unknown as {
      content: { subject: string; text: string; html: string };
    };
    const content = call.content;
    const plain = (text: string): string => text.replace(/\s/g, ' ');
    expect(plain(content.subject)).toBe('Truffe : prise de Amoxicilline pour Rex');
    expect(plain(content.text)).toContain('Posologie : 1/2 <comprimé> & demi');
    expect(content.html).toContain('1/2 &lt;comprimé&gt; &amp; demi');
    expect(plain(content.text)).toContain('Truffe ne vérifie ni ne calcule les doses');
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('[US-027] a dose whose occurrence is no longer pending is NOT_PENDING: the chain stays put (A8)', async () => {
    const e = seedDose(world.table, { occurrence: { state: 'done' } });
    await run(e.SK);
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'skipped', reason: 'NOT_PENDING' });
    expect(hook).not.toHaveBeenCalled();
  });

  it('[US-027] a stopped course (series not active) is NOT_PENDING: no chain step', async () => {
    const e = seedDose(world.table, { series: { state: 'ended' } });
    await run(e.SK);
    expect(entry(world.table, e.SK)).toMatchObject({ reason: 'NOT_PENDING' });
    expect(hook).not.toHaveBeenCalled();
  });

  it('[FR-071] an archived pet is PET_NOT_ACTIVE: no chain step', async () => {
    world.table.put({ ...world.table.get(`PET#${PET}`, 'META')!, status: 'archived' });
    const e = seedDose(world.table);
    await run(e.SK);
    expect(entry(world.table, e.SK)).toMatchObject({ reason: 'PET_NOT_ACTIVE' });
    expect(hook).not.toHaveBeenCalled();
  });

  it('[US-027] a user that is not active skips the entry and never advances a chain', async () => {
    seedProfile(world.table, { status: 'deleting' });
    const e = seedDose(world.table);
    await run(e.SK);
    expect(entry(world.table, e.SK)).toMatchObject({ reason: 'USER_NOT_ACTIVE' });
    expect(hook).not.toHaveBeenCalled();
  });

  it('[FR-072] [NFR-034] an email that SES refuses is re-queued, and the chain already advanced (A8)', async () => {
    world.deliver.mockResolvedValue({ outcome: 'failed', answered: true, errorName: 'Throttling' });
    const e = seedDose(world.table, { series: { channels: new Set(['inapp', 'email']) } });
    const res = await run(e.SK);
    expect(res.requeued).toBe(1);
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'pending' });
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('[NFR-006] a failing chain hook is logged with outcome error and never fails the batch', async () => {
    const error = vi.spyOn(logger, 'error');
    hook.mockRejectedValue(new Error('storage down'));
    const e = seedDose(world.table);
    const res = await run(e.SK);
    expect(res.inapp).toBe(1);
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'sent' });
    expect(error).toHaveBeenCalledWith(
      'dose chain step failed',
      expect.objectContaining({ event: 'DoseChainAdvanced', outcome: 'error', seq: 1 }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain('comprimé');
    error.mockRestore();
  });

  it('[FR-071] without a registered hook the sender still delivers', async () => {
    resetDoseChain();
    const e = seedDose(world.table);
    await run(e.SK);
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'sent' });
    expect(hook).not.toHaveBeenCalled();
  });

  it('[FR-071] an entry queued in a future slot is left alone: no delivery, no chain step', async () => {
    const e = seedDose(world.table, { entry: { slot: '2026-11-24T08:05' } });
    const res = await run(e.SK);
    expect(res.deferred).toBe(1);
    expect(notifications(world.table)).toHaveLength(0);
    expect(hook).not.toHaveBeenCalled();
  });
});

describe('dose re-plan (A3)', () => {
  const GAP = {
    seq: 2,
    dueDate: '2027-03-28',
    dueTime: '02:03',
    series: {
      anchorDate: '2027-03-28',
      courseStart: '2027-03-28',
      courseEnd: '2027-03-28',
      doseSchedule: { kind: 'times' as const, times: ['02:01', '02:03'] },
    },
  };

  it('[NFR-023] replanUser recomputes a dose slot with the dose engine, not with plain localToUtc', async () => {
    const e = seedDose(world.table, {
      ...GAP,
      entry: {
        slot: '2027-03-28T00:00',
        computedWith: { timeZone: 'Europe/Dublin', sendTime: '09:00' },
      },
    });
    const res = await replanUser(SUB, new Date('2027-03-20T10:00:00.000Z'));
    expect(res.moved).toBe(1);
    // plain localToUtc would give 01:00; the dose engine keeps dose 2 after dose 1
    expect(entry(world.table, e.SK)).toMatchObject({
      slot: '2027-03-28T01:05',
      computedWith: { timeZone: 'Europe/Paris', sendTime: '09:00' },
    });
  });

  it('[NFR-023] the sender lazy re-plan of a stale dose entry keeps the dose slot (A3)', async () => {
    const e = seedDose(world.table, {
      ...GAP,
      series: { ...GAP.series, channels: new Set(['inapp', 'email']) },
      entry: { computedWith: { timeZone: 'Europe/Dublin', sendTime: '09:00' } },
    });
    expect(e.slot).toBe('2027-03-28T01:05');
    world.clock.now = new Date('2027-03-28T01:06:00.000Z');
    const res = await run(e.SK);
    expect(res.inapp).toBe(1);
    // handled in its own slot (the email marker is keyed by it), not pulled back to the plain 01:00 slot
    expect(marker(world.table, '2027-03-28T01:05')).toBeDefined();
    expect(marker(world.table, '2027-03-28T01:00')).toBeUndefined();
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'sent' });
    expect(hook).toHaveBeenCalledWith(expect.objectContaining({ seq: 2, now: world.clock.now }));
  });

  it('[NFR-023] a stale dose entry whose new slot is a day old is TOO_LATE, and the chain still moves on', async () => {
    const e = seedDose(world.table, {
      entry: {
        slot: '2026-11-24T07:00',
        computedWith: { timeZone: 'Europe/Dublin', sendTime: '09:00' },
      },
    });
    world.clock.now = new Date('2026-11-26T08:02:00.000Z');
    await run(e.SK);
    expect(entry(world.table, e.SK)).toMatchObject({ status: 'skipped', reason: 'TOO_LATE' });
    expect(hook).toHaveBeenCalledTimes(1);
  });
});
