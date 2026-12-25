// Dose course end to end across the DST nights and the wall-clock schedules [US-027] [FR-071] [FR-072] [FR-213]
// [NFR-023] [NFR-034] (CL-08, CL-09; T002 A3, A4). Real create -> series -> entry -> sweep -> sender -> chain step ->
// next entry, over one in-memory table, Europe/Paris. The displayed `dueTime` of a dose never shifts; only its
// notification slot does, strictly increasing, so the chain never skips or inverts a dose.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerDoseChain, resetDoseChain } from '../../notifications/sender.ts';
import { entries, sweepSlot } from '../../notifications/scenarios/harness.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  createRec,
  doseNotifications,
  doseView,
  medication,
  nextKey,
  recordIdOf,
  resetRecordsWorld,
  type World,
} from './world.ts';

vi.mock('../../notifications/unsubscribe-token.ts', () => ({
  signUnsubscribeToken: () => Promise.resolve('tok'),
}));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
beforeEach(() => {
  world = resetRecordsWorld(ddb, { timeZone: 'Europe/Paris', sendTime: '09:00' });
  registerDoseChain();
});
afterEach(() => {
  resetDoseChain();
  expectAllCommandsSafe(ddb);
});

/** Creates the course at `now` and returns its record id. */
async function course(over: Record<string, unknown>, now: string): Promise<string> {
  const key = nextKey();
  const res = await createRec(medication(over), new Date(now), key);
  expect(res.replay).toBe(false);
  return recordIdOf(key);
}

describe('spring forward, Europe/Paris 2027-03-28 (02:00 -> 03:00)', () => {
  const SCHEDULE = { kind: 'times', times: ['02:00', '02:30', '03:00'] };

  it('[NFR-023] [FR-071] 02:00, 02:30 and 03:00: no inversion, no skipped dose, each sent once in its own slot (A3)', async () => {
    const id = await course(
      { schedule: SCHEDULE, start: '2027-03-28', end: { type: 'until', date: '2027-03-28' } },
      '2027-03-27T20:00:00Z',
    );
    // seq 1: 02:00 and seq 3: 03:00 both fall at 01:00Z; seq 2 (02:30 -> 03:30 CEST) at 01:30Z: dose 3 is pushed after dose 2.
    expect(doseView(world, id)).toMatchObject({
      state: 'active',
      currentSeq: 1,
      pendingSeqs: [1],
      pendingSlots: ['2027-03-28T01:00'],
    });

    await sweepSlot(world, '2027-03-28T01:00');
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSeqs: [2],
      pendingSlots: ['2027-03-28T01:30'],
    });
    expect(doseNotifications(world)).toEqual(['2027-03-28 02:00']);

    await sweepSlot(world, '2027-03-28T01:30');
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 3,
      pendingSeqs: [3],
      pendingSlots: ['2027-03-28T01:35'],
    });
    expect(doseNotifications(world)).toEqual(['2027-03-28 02:00', '2027-03-28 02:30']);

    await sweepSlot(world, '2027-03-28T01:35');
    // the displayed times are the wall-clock ones (never shifted), three doses, the course ended
    expect(doseNotifications(world)).toEqual([
      '2027-03-28 02:00',
      '2027-03-28 02:30',
      '2027-03-28 03:00',
    ]);
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      currentSeq: undefined,
      pendingSeqs: [],
      pendingSlots: [],
      inActiveIndex: false,
    });
    expect(entries(world.table, 'sent')).toHaveLength(3);
  });

  it('[NFR-023] [FR-071] a late sweep run sends the due dose only: the chain step uses the run clock (A4), the missed doses are not sent late', async () => {
    const id = await course(
      { schedule: SCHEDULE, start: '2027-03-28', end: { type: 'until', date: '2027-03-28' } },
      '2027-03-27T20:00:00Z',
    );
    // watermark at 23:00Z, then nothing until 01:35Z: the run processes slot 01:00; its chain step runs at the run
    // clock (01:37Z), after the send slots of doses 2 and 3: the chain ends (no dose is sent late, none is replayed).
    await sweepSlot(world, '2027-03-27T23:00');
    await sweepSlot(world, '2027-03-28T01:35', 'req-2');
    expect(doseNotifications(world)).toEqual(['2027-03-28 02:00']);
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      pendingSlots: [],
      pendingSeqs: [],
    });
  });

  it('[NFR-023] course start inside the gap: the doses of the day still come one by one (create at 00:30 local)', async () => {
    const id = await course(
      { schedule: SCHEDULE, start: '2027-03-28', end: { type: 'until', date: '2027-03-28' } },
      '2027-03-27T23:30:00Z', // 00:30 CET
    );
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 1,
      pendingSlots: ['2027-03-28T01:00'],
    });
  });
});

describe('fall back, Europe/Paris 2027-10-31 (03:00 -> 02:00)', () => {
  it('[NFR-023] [FR-071] 02:00, 02:30 (ambiguous: first occurrence) and 03:00: three doses, each sent once', async () => {
    const id = await course(
      {
        schedule: { kind: 'times', times: ['02:00', '02:30', '03:00'] },
        start: '2027-10-31',
        end: { type: 'until', date: '2027-10-31' },
      },
      '2027-10-30T20:00:00Z',
    );
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 1,
      pendingSlots: ['2027-10-31T00:00'],
    });

    await sweepSlot(world, '2027-10-31T00:00');
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSlots: ['2027-10-31T00:30'],
    });
    await sweepSlot(world, '2027-10-31T00:30');
    // 03:00 exists once, in CET (02:00Z)
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 3,
      pendingSlots: ['2027-10-31T02:00'],
    });
    await sweepSlot(world, '2027-10-31T02:00');

    expect(doseNotifications(world)).toEqual([
      '2027-10-31 02:00',
      '2027-10-31 02:30',
      '2027-10-31 03:00',
    ]);
    expect(doseView(world, id)).toMatchObject({ state: 'ended', pendingSlots: [] });
  });

  it('[NFR-023] a dose at 02:30 on the repeated hour is sent once, not twice (the 01:30Z slot holds nothing)', async () => {
    await course(
      {
        schedule: { kind: 'times', times: ['02:30'] },
        start: '2027-10-31',
        end: { type: 'until', date: '2027-10-31' },
      },
      '2027-10-30T20:00:00Z',
    );
    await sweepSlot(world, '2027-10-31T00:30');
    await sweepSlot(world, '2027-10-31T01:30', 'req-2');
    expect(doseNotifications(world)).toEqual(['2027-10-31 02:30']);
  });
});

describe('every 8 hours across midnight (wall clock)', () => {
  it('[FR-071] [US-027] 22:00, 06:00, 14:00, 22:00 over two days, then the course ends (CET, UTC+1)', async () => {
    const id = await course(
      {
        schedule: { kind: 'every_hours', every: 8, firstTime: '22:00' },
        start: '2027-01-10',
        end: { type: 'until', date: '2027-01-11' },
      },
      '2027-01-10T08:00:00Z',
    );
    const expected: [string, string, string][] = [
      ['2027-01-10T21:00', '2027-01-10', '22:00'],
      ['2027-01-11T05:00', '2027-01-11', '06:00'],
      ['2027-01-11T13:00', '2027-01-11', '14:00'],
      ['2027-01-11T21:00', '2027-01-11', '22:00'],
    ];
    const sent: string[] = [];
    for (const [i, [slot, date, time]] of expected.entries()) {
      expect(doseView(world, id)).toMatchObject({ currentSeq: i + 1, pendingSlots: [slot] });
      await sweepSlot(world, slot, `req-${i}`);
      sent.push(`${date} ${time}`);
      expect(doseNotifications(world)).toEqual(sent);
    }
    expect(doseView(world, id)).toMatchObject({
      state: 'ended',
      pendingSeqs: [],
      pendingSlots: [],
    });
  });
});

describe('weekdays', () => {
  it('[FR-071] Monday, Wednesday, Friday at 08:00 from a Wednesday: 13, 15, 18, 20 January, nothing on the other days', async () => {
    const id = await course(
      {
        schedule: { kind: 'weekdays', days: [1, 3, 5], times: ['08:00'] },
        start: '2027-01-13',
        end: { type: 'until', date: '2027-01-20' },
      },
      '2027-01-12T10:00:00Z',
    );
    for (const day of ['13', '15', '18', '20']) {
      await sweepSlot(world, `2027-01-${day}T07:00`, `req-${day}`);
    }
    expect(doseNotifications(world)).toEqual([
      '2027-01-13 08:00',
      '2027-01-15 08:00',
      '2027-01-18 08:00',
      '2027-01-20 08:00',
    ]);
    expect(doseView(world, id)).toMatchObject({ state: 'ended', pendingSlots: [] });
  });
});

describe('the first dose of a course created after its first slot', () => {
  it('[FR-071] [NFR-023] created at 09:30 for 09:00 and 21:00: the current dose is the 21:00 one (A4), the 09:00 dose is a past, unrecorded one', async () => {
    const id = await course(
      {
        schedule: { kind: 'times', times: ['09:00', '21:00'] },
        start: '2027-01-10',
        end: { type: 'until', date: '2027-01-10' },
      },
      '2027-01-10T08:30:00Z',
    );
    expect(doseView(world, id)).toMatchObject({
      currentSeq: 2,
      pendingSlots: ['2027-01-10T20:00'],
    });
    await sweepSlot(world, '2027-01-10T20:00');
    expect(doseNotifications(world)).toEqual(['2027-01-10 21:00']);
    expect(doseView(world, id)).toMatchObject({ state: 'ended' });
  });
});
