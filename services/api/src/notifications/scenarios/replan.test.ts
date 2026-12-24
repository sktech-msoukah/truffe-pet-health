// Time zone change depth suite [US-008] [FR-101] [NFR-023] [NFR-034]: Paris to Dublin at 07:30, from the profile
// change to the re-plan (`replanUser`, the sender's lazy re-plan) to the sweep slot.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { replanUser } from '../materialise.ts';
import { notifications } from '../scenario.ts';
import {
  SUB,
  create,
  entries,
  leadEntries,
  resetWorld,
  setProfile,
  sweepSlot,
  type World,
} from './harness.ts';

vi.mock('../unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
beforeEach(() => {
  world = resetWorld(ddb, { timeZone: 'Europe/Paris', sendTime: '09:00' });
});
afterEach(() => expectAllCommandsSafe(ddb));

// 2027-06-10, summer: Paris is UTC+2, Dublin (IST) is UTC+1.
const CREATED = new Date('2027-06-01T10:00:00.000Z');
const OLD_SLOT = '2027-06-09T07:00'; // 09:00 Paris
const NEW_SLOT = '2027-06-09T06:30'; // 07:30 Dublin

describe('time zone change Paris to Dublin, send time 07:30', () => {
  it('[US-008] [FR-101] the re-plan moves every pending entry to 07:30 Dublin, GSI2 follows, a second run changes nothing', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1, 0] }, CREATED);
    const count = entries(world.table, 'pending').length;
    expect(leadEntries(world.table, 'L001')[0]).toMatchObject({ slot: OLD_SLOT });

    setProfile(world, 'Europe/Dublin', '07:30');
    const first = await replanUser(SUB, CREATED);
    expect(first).toMatchObject({ moved: count, tooLate: 0, remaining: 0, unchanged: 0 });

    expect(leadEntries(world.table, 'L001')[0]).toMatchObject({
      localDate: '2027-06-09',
      sendAtUtc: '2027-06-09T06:30:00.000Z',
      slot: NEW_SLOT,
      computedWith: { timeZone: 'Europe/Dublin', sendTime: '07:30' },
    });
    expect(String(leadEntries(world.table, 'L001')[0]!.GSI2PK)).toContain(NEW_SLOT);
    expect(leadEntries(world.table, 'L000')[0]).toMatchObject({
      sendAtUtc: '2027-06-10T06:30:00.000Z',
    });
    expect(entries(world.table, 'pending').every((e) => !String(e.GSI2PK).includes('T07:00'))).toBe(
      true,
    );

    const second = await replanUser(SUB, CREATED);
    expect(second).toMatchObject({ moved: 0, tooLate: 0, unchanged: count });
  });

  it('[US-008] [FR-101] a timed lead 0 keeps its due time: 14:00 Paris (12:00Z) becomes 14:00 Dublin (13:00Z)', async () => {
    await create({ dueDate: '2027-06-10', dueTime: '14:00', leadDays: [0] }, CREATED);
    expect(leadEntries(world.table, 'L000')[0]).toMatchObject({
      sendAtUtc: '2027-06-10T12:00:00.000Z',
    });
    setProfile(world, 'Europe/Dublin', '07:30');
    await replanUser(SUB, CREATED);
    expect(leadEntries(world.table, 'L000')[0]).toMatchObject({
      localTime: '14:00',
      sendAtUtc: '2027-06-10T13:00:00.000Z',
    });
  });

  it('[US-008] [FR-101] after the re-plan the new slot sends once and the old slot sends nothing more', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1] }, CREATED);
    setProfile(world, 'Europe/Dublin', '07:30');
    await replanUser(SUB, CREATED);

    await sweepSlot(world, NEW_SLOT);
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(leadEntries(world.table, 'L001', 'sent')).toHaveLength(1);

    await sweepSlot(world, OLD_SLOT); // the slot the entry used to be in
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(notifications(world.table)).toHaveLength(1);
  });

  it('[US-008] [FR-101] without the batch re-plan, the sender re-plans lazily: a slot 32 minutes past is still inside the catch-up, sent once', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1] }, CREATED);
    setProfile(world, 'Europe/Dublin', '07:30');
    // The profile is committed but the re-plan never ran: the entry still sits in the Paris slot (07:00Z).
    // Dublin 07:30 is 06:30Z, past but inside the catch-up window: sent now, once.
    const run = await sweepSlot(world, OLD_SLOT);
    expect(run).toMatchObject({ groups: 1 });
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(leadEntries(world.table, 'L001', 'sent')).toHaveLength(1);
    await sweepSlot(world, '2027-06-09T07:05');
    expect(world.deliver).toHaveBeenCalledTimes(1);
  });

  it('[US-008] [FR-101] without the batch re-plan, a later new send time moves the entry lazily, nothing is sent in the old slot', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1] }, CREATED);
    setProfile(world, 'Europe/Dublin', '09:00'); // 08:00Z, after the old 07:00Z slot
    await sweepSlot(world, OLD_SLOT);
    expect(world.deliver).not.toHaveBeenCalled();
    expect(leadEntries(world.table, 'L001')[0]).toMatchObject({
      slot: '2027-06-09T08:00',
      computedWith: { timeZone: 'Europe/Dublin', sendTime: '09:00' },
    });
    await sweepSlot(world, '2027-06-09T08:00');
    expect(world.deliver).toHaveBeenCalledTimes(1);
    await sweepSlot(world, '2027-06-09T08:05');
    expect(world.deliver).toHaveBeenCalledTimes(1);
  });

  it('[US-008] [FR-101] an entry whose new slot is already past is skipped TOO_LATE, never sent late', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1] }, CREATED);
    setProfile(world, 'Europe/Dublin', '07:30');
    const late = new Date('2027-06-09T06:40:00.000Z'); // after 06:30Z, before the old 07:00Z slot
    const out = await replanUser(SUB, late);
    // L001 is past; the two follow-ups (F1, F7) are still ahead and move.
    expect(out).toMatchObject({ tooLate: 1, moved: 2 });
    expect(leadEntries(world.table, 'L001', 'skipped')[0]).toMatchObject({ reason: 'TOO_LATE' });
    await sweepSlot(world, OLD_SLOT);
    expect(world.deliver).not.toHaveBeenCalled();
  });
});
