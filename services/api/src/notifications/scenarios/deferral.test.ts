// Sweep deferral depth suite [FR-101] [FR-102] [FR-107] [US-034] [US-035] [US-037]: a user whose earlier slot was
// already swept (marker written) still gets a later entry (snooze wake-up, same-slot late entry) delivered. Verdict of
// the T043 investigation: the product defers by design (data-model 10.3 rule 2) and converges; it never defers forever.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snoozeOccurrence } from '../../reminders/occurrences.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { processUserGroup } from '../sender.ts';
import {
  PET,
  SUB,
  create,
  entries,
  resetWorld,
  senderDeps,
  sweepSlot,
  type World,
} from './harness.ts';

vi.mock('../unsubscribe-token.ts', () => ({ signUnsubscribeToken: () => Promise.resolve('tok') }));

const ddb = mockClient(DynamoDBDocumentClient);
let world: World;
beforeEach(() => {
  world = resetWorld(ddb);
});
afterEach(() => expectAllCommandsSafe(ddb));

const CREATED = new Date('2027-06-01T10:00:00.000Z');
const S1 = '2027-06-09T07:00'; // 09:00 Paris, lead 1 of A (due 2027-06-10)

describe('an entry planned after the user was already swept', () => {
  it('[US-034] [FR-101] a snooze wake-up in a LATER slot is sent normally after the earlier slot was swept', async () => {
    const a = await create({ dueDate: '2027-06-10', leadDays: [1, 0] }, CREATED);
    await sweepSlot(world, S1);
    expect(world.deliver).toHaveBeenCalledTimes(1);

    await snoozeOccurrence({
      sub: SUB,
      ref: { petId: PET, seriesId: a.seriesId, seq: 1 },
      expectedVersion: 1,
      snooze: { until: '2027-06-13' },
      now: new Date('2027-06-09T08:00:00.000Z'),
    });
    const wake = entries(world.table, 'pending').filter((e) => String(e.SK).endsWith('#S001'));
    expect(wake).toHaveLength(1);
    expect(wake[0]).toMatchObject({ slot: '2027-06-13T07:00' });

    const summary = await sweepSlot(world, '2027-06-13T07:00');
    expect(summary.groups).toBeGreaterThanOrEqual(1);
    expect(world.deliver).toHaveBeenCalledTimes(2);
    expect(entries(world.table, 'sent').some((e) => String(e.SK).endsWith('#S001'))).toBe(true);
  });

  it('[FR-102] [FR-107] an entry in an already swept slot is deferred to the next slot (rule 2), never lost, and sent there', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1] }, CREATED);
    await sweepSlot(world, S1);
    expect(world.deliver).toHaveBeenCalledTimes(1);

    // A second reminder whose entry is queued in the SAME, already swept slot (sender sees it late, e.g. a retry).
    const b = await create({ dueDate: '2027-06-10', leadDays: [1], title: 'Rappel' }, CREATED);
    expect(b.seriesId).toBeDefined();
    const ofB = () =>
      entries(world.table, 'pending').filter((e) => String(e.SK).includes(b.seriesId));
    const late = ofB().filter((e) => String(e.SK).endsWith('#L001'));
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ slot: S1 });

    world.clock.now = new Date('2027-06-09T07:02:00.000Z');
    const first = await processUserGroup(SUB, [String(late[0]!.SK)], senderDeps(world));
    expect(first.deferred).toBe(1);
    expect(world.deliver).toHaveBeenCalledTimes(1);
    const deferred = ofB().filter((e) => String(e.SK).endsWith('#L001'));
    expect(deferred).toHaveLength(1);
    expect(deferred[0]).toMatchObject({ slot: '2027-06-09T07:05' });

    // The deferral is bounded: the next slot has no marker yet, so the entry is sent there.
    await sweepSlot(world, '2027-06-09T07:05');
    expect(world.deliver).toHaveBeenCalledTimes(2);
    expect(ofB().filter((e) => String(e.SK).endsWith('#L001'))).toHaveLength(0);
  });

  it('[FR-102] an entry queued in a FUTURE slot of the sender clock is left alone (rule 1), and sent when its slot comes', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [1, 0] }, CREATED);
    await sweepSlot(world, S1);
    const l000 = entries(world.table, 'pending').filter((e) => String(e.SK).endsWith('#L000'));
    expect(l000).toHaveLength(1);
    // Clock still in S1 (test mode with asOf before the slot): no write, counted as deferred, entry unchanged.
    world.clock.now = new Date('2027-06-09T07:03:00.000Z');
    const out = await processUserGroup(SUB, [String(l000[0]!.SK)], senderDeps(world));
    expect(out.deferred).toBe(1);
    expect(entries(world.table, 'pending').filter((e) => String(e.SK).endsWith('#L000'))).toEqual(
      l000,
    );
    await sweepSlot(world, '2027-06-10T07:00');
    expect(world.deliver).toHaveBeenCalledTimes(2);
  });
});
