// Idempotency depth suite [NFR-006] [FR-102] [FR-100] [NFR-034]: concurrent sweeps, a retried sender and a double
// done with two keys each leave one attempt per entry and one next occurrence.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictError } from '../../platform/errors.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { processUserGroup } from '../sender.ts';
import { StuckSendingError } from '../sweep.ts';
import { marker, notifications, USER_PK } from '../scenario.ts';
import {
  SUB,
  create,
  done,
  entries,
  leadEntries,
  nextKey,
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
const SLOT = '2027-06-10T07:00'; // 09:00 Paris, lead 0 of a reminder due on 2027-06-10

const everyMonth = { type: 'every', every: 1, unit: 'month', ends: { type: 'never' } };

describe('concurrent sweeps', () => {
  it('[NFR-006] [FR-102] two sweeps started together: one holds the lease, the other skips, one email and one notification', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [0] }, CREATED);
    const [a, b] = await Promise.all([
      sweepSlot(world, SLOT, 'req-a'),
      sweepSlot(world, SLOT, 'req-b'),
    ]);
    expect([a.skipped, b.skipped].filter((s) => s === 'lease_held')).toHaveLength(1);
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(notifications(world.table)).toHaveLength(1);
    expect(leadEntries(world.table, 'L000', 'sent')).toHaveLength(1);
    expect(world.table.get(USER_PK, 'COUNTERS')).toMatchObject({ unreadNotifications: 1 });
  });

  it('[NFR-006] [FR-102] two sweeps without a lease (lease lost): both process the slot, the entry is still sent once', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [0] }, CREATED);
    const [e] = leadEntries(world.table, 'L000');
    world.clock.now = new Date('2027-06-10T07:02:00.000Z');
    const [x, y] = await Promise.all([
      processUserGroup(SUB, [String(e!.SK)], senderDeps(world)),
      processUserGroup(SUB, [String(e!.SK)], senderDeps(world)),
    ]);
    expect([x.status, y.status]).toContain('done');
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(notifications(world.table)).toHaveLength(1);
  });

  it('[NFR-006] a rewound watermark replays the slot: the terminal entry is not read again, nothing is sent twice', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [0] }, CREATED);
    await sweepSlot(world, SLOT, 'req-1');
    const wm = world.table.get('SYS#JOBS', 'notification-sweep')!;
    const { lastSlot: _drop, ...rest } = wm;
    world.table.put({ ...rest, leaseUntil: '2000-01-01T00:00:00.000Z' });
    await sweepSlot(world, SLOT, 'req-2');
    await sweepSlot(world, SLOT, 'req-3');
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(notifications(world.table)).toHaveLength(1);
  });
});

describe('a retried sender', () => {
  it('[NFR-006] a crash before the sent marker: the retried sweep sends once and writes one notification', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [0] }, CREATED);
    let crashed = false;
    world.table.failNext = (kind, input) => {
      if (!crashed && kind === 'Put' && String(input.Item?.SK).startsWith('SENT#')) {
        crashed = true;
        return new Error('timeout');
      }
      return undefined;
    };
    // §10.2 A: the throwing group is moved aside (groupFailures 1, retried about 10 minutes later), the run goes on
    // (v1.1 failed the run with SweepGroupError and held the slot, so the same slot was retried at once).
    await sweepSlot(world, SLOT, 'req-1');
    expect(world.deliver).not.toHaveBeenCalled();
    expect(leadEntries(world.table, 'L000')).toHaveLength(1); // still pending, in its retry slot
    expect(leadEntries(world.table, 'L000')[0]).toMatchObject({
      groupFailures: 1,
      retrySlot: '2027-06-10T07:15',
      slot: SLOT,
    });

    await sweepSlot(world, '2027-06-10T07:15', 'req-2');
    await sweepSlot(world, '2027-06-10T07:15', 'req-3');
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(notifications(world.table)).toHaveLength(1);
    expect(leadEntries(world.table, 'L000', 'sent')).toHaveLength(1);
    expect(marker(world.table, SLOT)).toMatchObject({ state: 'sent' });
  });

  it('[NFR-006] [F-06] [CR-02] a crash inside SES (marker `sending`): the group is parked, nothing holds the slot, later sweeps never resend, the entry ends SES_UNKNOWN', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [0] }, CREATED);
    // A running system has a watermark; without one the first run never looks back (no back-fill).
    world.table.put({
      PK: 'SYS#JOBS',
      SK: 'notification-sweep',
      entityType: 'SweepWatermark',
      lastSlot: '2027-06-10T06:55',
    });
    world.deliver.mockRejectedValueOnce(new Error('lambda timeout'));
    // §10.2 A: a throwing group no longer fails the run or holds the slot: it is moved aside (groupFailures 1, +10 min).
    await expect(sweepSlot(world, SLOT, 'req-1')).resolves.toMatchObject({
      groups: 1,
      slotsAdvanced: 1,
      lastSlot: SLOT,
    });
    expect(marker(world.table, SLOT)).toMatchObject({ state: 'sending' });
    expect(leadEntries(world.table, 'L000')[0]).toMatchObject({
      groupFailures: 1,
      retrySlot: '2027-06-10T07:15',
    });
    // The slot was passed: a repeated run at the same instant has nothing to do (v1.1 held the slot: groups 1).
    for (const owner of ['req-2', 'req-3']) {
      const run = await sweepSlot(world, SLOT, owner);
      expect(run).toMatchObject({ groups: 0, slotsAdvanced: 0 });
    }
    // Past the window the marker is reported stuck (alarm), still never resent, and the entry records SES_UNKNOWN.
    await expect(sweepSlot(world, '2027-06-10T07:20', 'req-4')).rejects.toBeInstanceOf(
      StuckSendingError,
    );
    expect(world.deliver).toHaveBeenCalledTimes(1);
    expect(leadEntries(world.table, 'L000', 'sent')[0]).toMatchObject({
      outcomes: { inapp: 'sent', email: 'skipped:SES_UNKNOWN' },
    });
    expect(marker(world.table, SLOT)).toMatchObject({ state: 'sending' });
  });

  it('[NFR-006] a failed SES answer is retried within the cap, then one email is sent', async () => {
    await create({ dueDate: '2027-06-10', leadDays: [0] }, CREATED);
    world.deliver
      .mockResolvedValueOnce({ outcome: 'failed', answered: true, errorName: 'ServiceUnavailable' })
      .mockResolvedValue({ outcome: 'sent', messageId: 'm2' });
    await sweepSlot(world, SLOT, 'req-1');
    expect(world.deliver).toHaveBeenCalledTimes(1);
    await sweepSlot(world, '2027-06-10T07:10', 'req-2');
    await sweepSlot(world, '2027-06-10T07:40', 'req-3');
    expect(world.deliver).toHaveBeenCalledTimes(2);
    expect(notifications(world.table)).toHaveLength(1);
  });
});

describe('a double done with two keys', () => {
  const setup = async () => {
    const created = await create(
      { dueDate: '2027-06-10', recurrence: everyMonth, repeatFrom: 'due', leadDays: [0] },
      CREATED,
    );
    return created.seriesId;
  };
  const now = new Date('2027-06-10T12:00:00.000Z');

  it('[NFR-006] [FR-094] sequential: key B on an occurrence already done with key A is a 409, the series moved once', async () => {
    const seriesId = await setup();
    const keyA = nextKey();
    const a = await done(seriesId, 1, now, '2027-06-10', keyA);
    expect(a.replay).toBe(false);
    await expect(done(seriesId, 1, now, '2027-06-10', nextKey())).rejects.toBeInstanceOf(
      ConflictError,
    );
    const again = await done(seriesId, 1, now, '2027-06-10', keyA);
    expect(again.replay).toBe(true);

    const pending = entries(world.table, 'pending');
    expect(pending.every((e) => String(e.SK).includes('#000002#'))).toBe(true);
    expect(pending.length).toBeGreaterThan(0);
    expect(leadEntries(world.table, 'L000')).toHaveLength(1);
    expect(entries(world.table).some((e) => String(e.SK).includes('#000003#'))).toBe(false);
    expect(world.table.get(`PET#${a.result.occurrence.petId}`, `RSER#${seriesId}`)).toMatchObject({
      currentSeq: 2,
      version: 2,
    });
  });

  it('[NFR-006] [FR-094] concurrent with two keys: exactly one wins, the other gets the conflict, one next occurrence', async () => {
    const seriesId = await setup();
    const results = await Promise.allSettled([
      done(seriesId, 1, now, '2027-06-10', nextKey()),
      done(seriesId, 1, now, '2027-06-10', nextKey()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost!.status === 'rejected' && lost!.reason).toBeInstanceOf(ConflictError);
    expect(leadEntries(world.table, 'L000')).toHaveLength(1);
    expect(entries(world.table, 'pending').every((e) => String(e.SK).includes('#000002#'))).toBe(
      true,
    );
  });

  it('[NFR-006] [FR-094] concurrent with the same key: one close, the other is the replay', async () => {
    const seriesId = await setup();
    const key = nextKey();
    const [a, b] = await Promise.all([
      done(seriesId, 1, now, '2027-06-10', key),
      done(seriesId, 1, now, '2027-06-10', key),
    ]);
    expect([a.replay, b.replay].sort()).toEqual([false, true]);
    expect(leadEntries(world.table, 'L000')).toHaveLength(1);
    expect(entries(world.table, 'pending').every((e) => String(e.SK).includes('#000002#'))).toBe(
      true,
    );
  });
});
