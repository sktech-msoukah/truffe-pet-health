// DST depth suite [FR-101] [NFR-023] [NFR-034]: from create to the entry slot to the sweep slot, with the real
// series, materialise, sweep and sender modules. Europe/Paris, 2027-03-28 (spring forward 02:00 -> 03:00) and
// 2027-10-31 (fall back 03:00 -> 02:00).
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { USER_PK, notifications } from '../scenario.ts';
import { create, done, leadEntries, resetWorld, sweepSlot, type World } from './harness.ts';

vi.mock('../unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
afterEach(() => expectAllCommandsSafe(ddb));

interface Case {
  name: string;
  dueDate: string;
  sendTime: string;
  dueTime?: string;
  utc: string;
  slot: string;
}

const CASES: Case[] = [
  // Spring forward: 02:30 does not exist and moves forward by the gap to 03:30 CEST (01:30Z).
  {
    name: 'spring forward, send time 02:30 (nonexistent) moves to 03:30 CEST',
    dueDate: '2027-03-28',
    sendTime: '02:30',
    utc: '2027-03-28T01:30:00.000Z',
    slot: '2027-03-28T01:30',
  },
  {
    name: 'spring forward, send time 09:00 is CEST (UTC+2)',
    dueDate: '2027-03-28',
    sendTime: '09:00',
    utc: '2027-03-28T07:00:00.000Z',
    slot: '2027-03-28T07:00',
  },
  {
    name: 'spring forward, timed lead 0 at 02:30 (nonexistent) moves to 03:30 CEST',
    dueDate: '2027-03-28',
    sendTime: '09:00',
    dueTime: '02:30',
    utc: '2027-03-28T01:30:00.000Z',
    slot: '2027-03-28T01:30',
  },
  // Fall back: 02:30 happens twice, the earlier offset (CEST, UTC+2) wins: 00:30Z.
  {
    name: 'fall back, send time 02:30 (ambiguous) takes the first, CEST',
    dueDate: '2027-10-31',
    sendTime: '02:30',
    utc: '2027-10-31T00:30:00.000Z',
    slot: '2027-10-31T00:30',
  },
  {
    name: 'fall back, send time 09:00 is CET (UTC+1)',
    dueDate: '2027-10-31',
    sendTime: '09:00',
    utc: '2027-10-31T08:00:00.000Z',
    slot: '2027-10-31T08:00',
  },
  {
    name: 'fall back, timed lead 0 at 02:30 (ambiguous) takes the first, CEST',
    dueDate: '2027-10-31',
    sendTime: '09:00',
    dueTime: '02:30',
    utc: '2027-10-31T00:30:00.000Z',
    slot: '2027-10-31T00:30',
  },
];

describe.each(CASES)('DST end to end: $name', (c) => {
  beforeEach(() => {
    world = resetWorld(ddb, { sendTime: c.sendTime });
  });

  it('[FR-101] [NFR-023] create plans the entry in the right UTC slot, the sweep of that slot sends once', async () => {
    const createdAt = new Date(new Date(c.utc).getTime() - 5 * 86_400_000);
    const out = await create(
      {
        dueDate: c.dueDate,
        leadDays: [0],
        ...(c.dueTime === undefined ? {} : { dueTime: c.dueTime }),
      },
      createdAt,
    );
    const [lead0] = leadEntries(world.table, 'L000');
    expect(lead0).toMatchObject({
      status: 'pending',
      localDate: c.dueDate,
      sendAtUtc: c.utc,
      slot: c.slot,
    });
    expect(String(lead0!.GSI2PK)).toContain(c.slot);
    if (c.dueTime !== undefined) expect(lead0).toMatchObject({ localTime: c.dueTime });

    // A sweep ten minutes early finds nothing in its slots: the entry is not read early.
    const early = new Date(new Date(`${c.slot}:00.000Z`).getTime() - 10 * 60_000);
    await sweepSlot(world, early.toISOString().slice(0, 16));
    expect(world.deliver).not.toHaveBeenCalled();
    expect(leadEntries(world.table, 'L000')).toHaveLength(1);

    const run = await sweepSlot(world, c.slot);
    expect(run).toMatchObject({ mode: 'run', groups: 1, lastSlot: c.slot });
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(leadEntries(world.table, 'L000', 'sent')).toHaveLength(1);
    expect(leadEntries(world.table, 'L000')).toHaveLength(0);
    expect(notifications(world.table)).toHaveLength(1);
    expect(out.seriesId).toBeDefined();

    // A second sweep of the same slot (watermark reset) never sends again.
    world.table.put({
      ...world.table.get('SYS#JOBS', 'notification-sweep')!,
      lastSlot: undefined,
    });
    await sweepSlot(world, c.slot, 'req-2');
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(world.table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 1 });
  });
});

describe('DST end to end across a done', () => {
  beforeEach(() => {
    world = resetWorld(ddb, { sendTime: '09:00' });
  });

  it('[FR-101] [NFR-023] a weekly series done on 2027-03-21 plans the next entry on the DST day at 07:00Z, not 08:00Z', async () => {
    const created = await create(
      {
        dueDate: '2027-03-21',
        leadDays: [0],
        recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'never' } },
      },
      new Date('2027-03-15T10:00:00.000Z'),
    );
    expect(leadEntries(world.table, 'L000')[0]).toMatchObject({
      sendAtUtc: '2027-03-21T08:00:00.000Z', // CET
    });
    const out = await done(created.seriesId, 1, new Date('2027-03-21T12:00:00.000Z'), '2027-03-21');
    expect(out.replay).toBe(false);
    const pending = leadEntries(world.table, 'L000');
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      localDate: '2027-03-28',
      sendAtUtc: '2027-03-28T07:00:00.000Z', // CEST
      slot: '2027-03-28T07:00',
    });
    await sweepSlot(world, '2027-03-28T07:00');
    expect(world.deliver).toHaveBeenCalledTimes(1);
  });

  it('[FR-101] [NFR-023] a weekly series done on 2027-10-24 plans the next entry on the fall-back day at 08:00Z', async () => {
    const created = await create(
      {
        dueDate: '2027-10-24',
        leadDays: [0],
        recurrence: { type: 'every', every: 1, unit: 'week', ends: { type: 'never' } },
      },
      new Date('2027-10-18T10:00:00.000Z'),
    );
    await done(created.seriesId, 1, new Date('2027-10-24T12:00:00.000Z'), '2027-10-24');
    const pending = leadEntries(world.table, 'L000');
    expect(pending[0]).toMatchObject({
      localDate: '2027-10-31',
      sendAtUtc: '2027-10-31T08:00:00.000Z', // CET
    });
    await sweepSlot(world, '2027-10-31T08:00');
    expect(world.deliver).toHaveBeenCalledTimes(1);
  });
});
