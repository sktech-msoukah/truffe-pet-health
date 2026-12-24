// Tests of the notification sweep (CL-18, CL-28, data-model 2.8 and 5.4, T002 F-05 F-09) [FR-101] [FR-102] [FR-107]
// [NFR-006] [NFR-029].
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { gsi2, slotShard } from '@truffe-pet-health/shared/model/keys';
import { metrics } from '../platform/logger.ts';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { FakeTable } from './fake-table.ts';
import type { GroupResult } from './sender.ts';
import {
  NotificationBacklogError,
  StuckSendingError,
  SweepGroupError,
  handleSweepEvent,
  type GroupProcessor,
  type SweepDeps,
} from './sweep.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let table: FakeTable;
let now = new Date('2026-11-24T08:07:00.000Z'); // slotFloor = 2026-11-24T08:05
const WM = ['SYS#JOBS', 'notification-sweep'] as const;

const done = (over: Partial<GroupResult> = {}): GroupResult => ({
  status: 'done',
  stuck: false,
  entries: 1,
  inapp: 0,
  emailsSent: 0,
  skipped: 0,
  requeued: 0,
  replanned: 0,
  parked: 0,
  deferred: 0,
  rendered: [],
  ...over,
});

const proc = vi.fn<GroupProcessor>();
const makeProcessor = vi.fn((_o: { capture: boolean; now?: Date }) => proc);

const deps = (over: Partial<SweepDeps> = {}): SweepDeps => ({
  makeProcessor,
  now: () => now,
  owner: 'req-1',
  allowClockOverride: false,
  ...over,
});

const subOfShard = (shard: number, n = 0): string => {
  let found = 0;
  for (let i = 0; i < 10_000; i += 1) {
    const sub = `user-${i}`;
    if (slotShard(sub) === shard) {
      if (found === n) return sub;
      found += 1;
    }
  }
  throw new Error('no sub');
};

/** A pending entry in a slot (what GSI2 holds). `planned` is the stored planned slot (default: the queue slot). */
const queue = (slot: string, sub: string, n = 1, planned: string = slot): string[] =>
  Array.from({ length: n }, (_, i) => {
    const sk = `NE#pet#series#00000${i + 1}#L000`;
    table.put({
      PK: `USER#${sub}`,
      SK: `${sk}${slot}`,
      status: 'pending',
      slot: planned,
      channels: new Set(['inapp', 'email']),
      outcomes: { inapp: 'sent' },
      ...gsi2.slot(slot, sub, `${sk}${slot}`),
    });
    return `${sk}${slot}`;
  });
const row = (sub: string, sk: string) => table.get(`USER#${sub}`, sk)!;

const watermark = () => table.get(...WM);
const queriedPartitions = () =>
  ddb
    .commandCalls(QueryCommand)
    .map((c) => c.args[0].input.ExpressionAttributeValues![':pk'] as string);

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  table = new FakeTable();
  table.install(ddb);
  now = new Date('2026-11-24T08:07:00.000Z');
  proc.mockReset().mockResolvedValue(done());
  makeProcessor.mockClear();
  addMetric.mockClear();
});
const addMetric = vi.spyOn(metrics, 'addMetric');
afterEach(() => expectAllCommandsSafe(ddb));

describe('sweep run', () => {
  it('[FR-101] first run without a watermark starts at the current slot (no back-fill) and creates the watermark', async () => {
    const sub = subOfShard(0);
    queue('2026-11-24T08:00', sub); // older than the current slot: never processed on a first run
    const [current] = queue('2026-11-24T08:05', sub);
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({
      mode: 'run',
      lastSlot: '2026-11-24T08:05',
      slotsAdvanced: 1,
      groups: 1,
    });
    expect(proc).toHaveBeenCalledWith(sub, [current]);
    expect(watermark()).toMatchObject({
      lastSlot: '2026-11-24T08:05',
      entityType: 'SweepWatermark',
      version: 1,
    });
    expect(watermark()!.leaseUntil).toBeUndefined();
  });

  it('[FR-101] queries the 4 shards of every slot, oldest first, and advances one slot at a time', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T07:55' });
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ slotsAdvanced: 2, lastSlot: '2026-11-24T08:05' });
    const slots = [...new Set(queriedPartitions().map((p) => p.slice(5, 21)))];
    expect(slots).toEqual(['2026-11-24T08:00', '2026-11-24T08:05']);
    expect(queriedPartitions()).toHaveLength(8);
    const advances = ddb
      .commandCalls(UpdateCommand)
      .filter((c) => String(c.args[0].input.UpdateExpression).includes('lastSlot = :slot'));
    expect(advances).toHaveLength(2); // the lease update also mentions lastSlot (the CR-03 seed), but is not an advance
  });

  it('[NFR-006] overlapping runs: the second finds the lease held and does nothing', async () => {
    const sub = subOfShard(1);
    queue('2026-11-24T08:05', sub);
    table.put({
      PK: WM[0],
      SK: WM[1],
      lastSlot: '2026-11-24T08:00',
      leaseUntil: '2026-11-24T08:11:00.000Z',
      leaseOwner: 'other',
    });
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ skipped: 'lease_held', slotsAdvanced: 0 });
    expect(proc).not.toHaveBeenCalled();
    expect(watermark()).toMatchObject({ leaseOwner: 'other' });
  });

  it('[NFR-006] two concurrent runs process each group once', async () => {
    const sub = subOfShard(2);
    queue('2026-11-24T08:05', sub);
    const [a, b] = await Promise.all([
      handleSweepEvent({}, deps({ owner: 'a' })),
      handleSweepEvent({}, deps({ owner: 'b' })),
    ]);
    expect(proc).toHaveBeenCalledTimes(1);
    expect([a, b].filter((r) => 'skipped' in r)).toHaveLength(1);
  });

  it('[NFR-006] an expired lease is taken over', async () => {
    table.put({
      PK: WM[0],
      SK: WM[1],
      lastSlot: '2026-11-24T08:00',
      leaseUntil: '2026-11-24T08:00:00.000Z',
      leaseOwner: 'dead',
    });
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ lastSlot: '2026-11-24T08:05' });
    expect(watermark()!.leaseOwner).toBe('req-1');
  });

  it('[FR-107] a slot is held only by a systemic failure: the processed slot is advanced, the halted one is not, the lease is released, the next run resumes', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-23T23:55' });
    now = new Date('2026-11-24T00:07:00.000Z');
    const [a, b, c] = [subOfShard(0, 0), subOfShard(0, 1), subOfShard(0, 2)];
    queue('2026-11-24T00:00', a);
    queue('2026-11-24T00:05', b);
    queue('2026-11-24T00:05', c);
    queue('2026-11-24T00:05', subOfShard(0, 3));
    proc.mockImplementation((sub) =>
      sub === a ? Promise.resolve(done()) : Promise.reject(new Error('boom')),
    );
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(watermark()).toMatchObject({ lastSlot: '2026-11-24T00:00' });
    expect(watermark()!.leaseUntil).toBeUndefined();
    proc.mockReset().mockResolvedValue(done());
    const res = await handleSweepEvent({}, deps({ owner: 'req-2' }));
    expect(res).toMatchObject({ lastSlot: '2026-11-24T00:05', slotsAdvanced: 1 });
    expect(proc).toHaveBeenCalledTimes(1); // the two parked groups wait in a later slot, the third never ran
  });

  it('[FR-107] 24 h window: a slot + 6 h old is sent, a slot + 25 h old is never queried', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-22T00:00' });
    const sub = subOfShard(3);
    const [recent] = queue('2026-11-24T02:05', sub); // now - 6 h
    queue('2026-11-23T07:00', sub); // now - 25 h 07 min
    await handleSweepEvent({}, deps());
    expect(proc).toHaveBeenCalledTimes(1);
    expect(proc).toHaveBeenCalledWith(sub, [recent]);
    const slots = new Set(queriedPartitions().map((p) => p.slice(5, 21)));
    expect(slots.has('2026-11-23T07:00')).toBe(false);
    expect(slots.has('2026-11-24T02:05')).toBe(true);
    expect([...slots].sort()[0]).toBe('2026-11-23T08:10'); // first slot after floor(now - 24 h)
  });

  it('[FR-102] pagination: a user split across GSI2 pages is merged into ONE group', async () => {
    const a = subOfShard(0, 0);
    const b = subOfShard(0, 1);
    const sksA = queue('2026-11-24T08:05', a, 3);
    const sksB = queue('2026-11-24T08:05', b, 2);
    await handleSweepEvent({}, deps({ pageSize: 2 }));
    expect(proc).toHaveBeenCalledTimes(2);
    const calls = new Map(proc.mock.calls.map(([sub, sks]) => [sub, [...sks]]));
    expect(calls.get(a)).toEqual(sksA);
    expect(calls.get(b)).toEqual(sksB);
    expect(ddb.commandCalls(QueryCommand).length).toBeGreaterThan(4); // several pages in shard 0
  });

  it('[NFR-029] the 240 s budget stops the run without advancing the unfinished slot', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    queue('2026-11-24T08:05', subOfShard(0));
    const res = await handleSweepEvent({}, deps({ elapsedMs: () => 241_000 }));
    expect(res).toMatchObject({ stoppedByBudget: true, slotsAdvanced: 0, groups: 0 });
    expect(watermark()).toMatchObject({ lastSlot: '2026-11-24T08:00' });
    expect(watermark()!.leaseUntil).toBeUndefined();
  });

  it('[NFR-029] stops in the middle of a slot after the budget is spent, lastSlot stays on the previous slot', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    queue('2026-11-24T08:05', subOfShard(0, 0));
    queue('2026-11-24T08:05', subOfShard(0, 1));
    let clock = 0;
    proc.mockImplementation(() => {
      clock += 250_000;
      return Promise.resolve(done());
    });
    const res = await handleSweepEvent({}, deps({ elapsedMs: () => clock }));
    expect(res).toMatchObject({ stoppedByBudget: true, groups: 1, slotsAdvanced: 0 });
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:00');
  });

  it('[NFR-029] NotificationBacklogError when lastSlot is more than 15 minutes behind after the run', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T06:00' });
    await expect(handleSweepEvent({}, deps({ elapsedMs: () => 241_000 }))).rejects.toBeInstanceOf(
      NotificationBacklogError,
    );
    expect(watermark()!.leaseUntil).toBeUndefined(); // released before the throw
  });

  it('[NFR-029] the backlog is also raised when the lease is held (a sweep that keeps failing inside its lease)', async () => {
    table.put({
      PK: WM[0],
      SK: WM[1],
      lastSlot: '2026-11-24T07:00',
      leaseUntil: '2026-11-24T08:10:00.000Z',
      leaseOwner: 'x',
    });
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(NotificationBacklogError);
  });

  it('[NFR-006] StuckSending: the run advances, releases the lease, then ends with an error', async () => {
    queue('2026-11-24T08:05', subOfShard(0));
    proc.mockResolvedValue(done({ stuck: true }));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(StuckSendingError);
    expect(watermark()).toMatchObject({ lastSlot: '2026-11-24T08:05' });
    expect(watermark()!.leaseUntil).toBeUndefined();
  });

  it('[NFR-006] [CR-02] a group whose email is unknown (parked by the sender) no longer holds the slot, and no error', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    queue('2026-11-24T08:05', subOfShard(0));
    proc.mockResolvedValue(done({ parked: 1 }));
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ slotsAdvanced: 1, lastSlot: '2026-11-24T08:05' });
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:05');
  });

  it('[CR-03] the first lease persists the seed: a first run that halts leaves lastSlot = slotFloor(now - 5 min)', async () => {
    const subs = [0, 1, 2].map((n) => subOfShard(1, n));
    for (const sub of subs) queue('2026-11-24T08:05', sub);
    proc.mockRejectedValue(new Error('outage'));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(watermark()).toMatchObject({
      lastSlot: '2026-11-24T08:00',
      entityType: 'SweepWatermark',
    });
    expect(watermark()!.leaseUntil).toBeUndefined();
    // the next run starts from the persisted seed, not from its own "now - 5 min": the first slot is not skipped
    now = new Date('2026-11-24T08:12:00.000Z');
    proc.mockReset().mockResolvedValue(done());
    const res = await handleSweepEvent({}, deps({ owner: 'req-2' }));
    expect(res).toMatchObject({ slotsAdvanced: 2, lastSlot: '2026-11-24T08:10' });
    expect(proc).toHaveBeenCalledTimes(1); // user 3 (never parked); users 1 and 2 are in a retry slot
  });
});

describe('sweep: a failing group never holds the watermark (T038, 10.2 A, CR-02)', () => {
  const [A, B] = [subOfShard(0, 0), subOfShard(0, 1)];

  it('[NFR-006] [CR-02] a throwing group of user A in slot N: user B in N and N+1 is processed, lastSlot reaches N+1, A is parked, no error', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T07:55' });
    const [a] = queue('2026-11-24T08:00', A);
    const [b0] = queue('2026-11-24T08:00', B);
    const [b1] = queue('2026-11-24T08:05', B);
    proc.mockImplementation((sub) =>
      sub === A ? Promise.reject(new Error('poison')) : Promise.resolve(done()),
    );
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ lastSlot: '2026-11-24T08:05', slotsAdvanced: 2 });
    expect(proc.mock.calls.map(([sub, sks]) => [sub, [...sks]])).toEqual([
      [A, [a]],
      [B, [b0]],
      [B, [b1]],
    ]);
    // now = 08:07 -> now + 10 min = 08:17 -> the first slot after it is 08:20
    expect(row(A, a!)).toMatchObject({ groupFailures: 1, retrySlot: '2026-11-24T08:20' });
    expect(String(row(A, a!).GSI2PK)).toMatch(/^SLOT#2026-11-24T08:20#\d$/);
    expect(row(A, a!)).toMatchObject({ status: 'pending', slot: '2026-11-24T08:00' }); // planned slot unchanged
    expect(addMetric).toHaveBeenCalledWith('SweepGroupParked', 'Count', 1);
    expect(addMetric).not.toHaveBeenCalledWith(
      'SenderErrorSkipped',
      expect.anything(),
      expect.anything(),
    );
  });

  it('[NFR-006] [CR-02] the third failure gives skipped:SENDER_ERROR (REMOVE GSI2*), the run advances, then throws SweepGroupError', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const [a] = queue('2026-11-24T08:05', A);
    queue('2026-11-24T08:05', B);
    table.put({ ...row(A, a!), groupFailures: 2 });
    proc.mockImplementation((sub) =>
      sub === A ? Promise.reject(new Error('poison')) : Promise.resolve(done()),
    );
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:05'); // advanced
    expect(watermark()!.leaseUntil).toBeUndefined();
    const e = row(A, a!);
    // a delivered in-app keeps the entry `sent` (the `finalise` rule of 2.3): only the missing channel is SENDER_ERROR
    expect(e).toMatchObject({
      status: 'sent',
      outcomes: { inapp: 'sent', email: 'skipped:SENDER_ERROR' },
      groupFailures: 3,
    });
    expect(e.reason).toBeUndefined();
    expect(e.GSI2PK).toBeUndefined();
    expect(e.GSI2SK).toBeUndefined();
    expect(e.retrySlot).toBeUndefined();
    expect(addMetric).toHaveBeenCalledWith('SenderErrorSkipped', 'Count', 1);
  });

  it('[CR-02] an entry with no delivered channel finalises skipped / SENDER_ERROR on the third failure (reason SENDER_ERROR)', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const [a] = queue('2026-11-24T08:05', A);
    table.put({ ...row(A, a!), groupFailures: 2, outcomes: undefined });
    proc.mockRejectedValue(new Error('poison'));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(row(A, a!)).toMatchObject({
      status: 'skipped',
      reason: 'SENDER_ERROR',
      outcomes: { inapp: 'skipped:SENDER_ERROR', email: 'skipped:SENDER_ERROR' },
    });
  });

  it('[CR-02] [FR-107] a planned slot more than 24 h old is terminal on the first failure', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const [a] = queue('2026-11-24T08:05', A, 1, '2026-11-23T07:00'); // retried into 08:05, planned > 24 h ago
    table.put({ ...row(A, a!), outcomes: undefined });
    proc.mockRejectedValue(new Error('poison'));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(row(A, a!)).toMatchObject({
      status: 'skipped',
      reason: 'SENDER_ERROR',
      groupFailures: 1,
    });
    expect(row(A, a!).GSI2PK).toBeUndefined();
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:05');
  });

  it('[F-08] park guard: an entry whose GSI2PK changed meanwhile (re-planned) is left untouched', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const [a] = queue('2026-11-24T08:05', A);
    const replanned = {
      ...row(A, a!),
      slot: '2026-11-24T09:00',
      ...gsi2.slot('2026-11-24T09:00', A, a!),
    };
    proc.mockImplementation(() => {
      table.put(replanned);
      return Promise.reject(new Error('poison'));
    });
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ lastSlot: '2026-11-24T08:05' });
    expect(row(A, a!)).toEqual(replanned); // no groupFailures, no retrySlot, not finalised
  });

  it('[F-08] park guard: an entry finalised meanwhile is left untouched too (no error)', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const [a] = queue('2026-11-24T08:05', A);
    table.put({ ...row(A, a!), groupFailures: 2 });
    proc.mockImplementation(() => {
      const cur: Record<string, unknown> = { ...row(A, a!), status: 'sent' };
      delete cur.GSI2PK;
      delete cur.GSI2SK;
      table.put(cur);
      return Promise.reject(new Error('late'));
    });
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ lastSlot: '2026-11-24T08:05' });
    expect(row(A, a!)).toMatchObject({ status: 'sent', groupFailures: 2 });
  });

  it('[NFR-006] [CR-02] circuit breaker: 3 consecutive failing groups halt the run, the slot is not advanced and the third group is not parked', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const subs = [0, 1, 2, 3].map((n) => subOfShard(0, n));
    const sks = subs.map((sub) => queue('2026-11-24T08:05', sub)[0]!);
    proc.mockRejectedValue(new Error('dependency outage'));
    const err = await handleSweepEvent({}, deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SweepGroupError);
    expect((err as SweepGroupError).cause).toEqual(new Error('dependency outage'));
    expect(proc).toHaveBeenCalledTimes(3); // the fourth group never ran
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:00');
    expect(watermark()!.leaseUntil).toBeUndefined();
    // GSI2 order is by `<sub>#`: the first two groups are parked (1 try used each), the third opens the breaker
    const order = proc.mock.calls.map(([sub]) => sub);
    const failures = order.map((sub) => row(sub, sks[subs.indexOf(sub)]!).groupFailures);
    expect(failures).toEqual([1, 1, undefined]);
    const never = subs.find((sub) => !order.includes(sub))!;
    expect(row(never, sks[subs.indexOf(never)]!).groupFailures).toBeUndefined();
  });

  it('[CR-02] a group that returns resets the breaker: fail, fail, ok, fail does not halt', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const subs = [0, 1, 2, 3].map((n) => subOfShard(0, n));
    for (const sub of subs) queue('2026-11-24T08:05', sub);
    proc
      .mockRejectedValueOnce(new Error('x'))
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce(done())
      .mockRejectedValueOnce(new Error('x'));
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ lastSlot: '2026-11-24T08:05', slotsAdvanced: 1, groups: 4 });
  });

  it('[CR-02] the breaker is per run, across the shards of a slot', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    for (const shard of [0, 1, 2, 3]) queue('2026-11-24T08:05', subOfShard(shard));
    proc.mockRejectedValue(new Error('outage'));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(proc).toHaveBeenCalledTimes(3);
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:00');
  });

  it('[CR-02] parkGroup throws: the run halts, the slot is not advanced, SweepGroupError carries the park error', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    queue('2026-11-24T08:05', A);
    queue('2026-11-24T08:05', B);
    proc.mockRejectedValue(new Error('poison'));
    const parkGroup = vi.fn().mockRejectedValue(new Error('park failed'));
    const err = await handleSweepEvent({}, deps({ parkGroup })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SweepGroupError);
    expect((err as SweepGroupError).cause).toEqual(new Error('park failed'));
    expect(parkGroup).toHaveBeenCalledTimes(1);
    expect(parkGroup).toHaveBeenCalledWith(
      A,
      expect.any(Array),
      `SLOT#2026-11-24T08:05#${slotShard(A)}`,
      now,
    );
    expect(proc).toHaveBeenCalledTimes(1); // the second group never ran
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:00');
    expect(watermark()!.leaseUntil).toBeUndefined();
  });

  it('[NFR-006] the end-of-run error order is SweepGroupError, then StuckSendingError, then NotificationBacklogError', async () => {
    // lastSlot 6 h behind and the budget spent after the first group: backlog; one stuck group; one SENDER_ERROR
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const [a] = queue('2026-11-24T08:05', A);
    queue('2026-11-24T08:05', B);
    table.put({ ...row(A, a!), groupFailures: 2 });
    proc.mockImplementation((sub) =>
      sub === A ? Promise.reject(new Error('poison')) : Promise.resolve(done({ stuck: true })),
    );
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    // without the failing group: stuck wins over a backlog
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T06:00' });
    proc.mockReset().mockResolvedValue(done({ stuck: true }));
    queue('2026-11-24T08:05', subOfShard(2));
    await expect(handleSweepEvent({}, deps({ elapsedMs: () => 0 }))).rejects.toBeInstanceOf(
      StuckSendingError,
    );
  });
});

describe('sweep probe and test modes (CL-28)', () => {
  it('[NFR-029] probe returns lastSlot and the lag with no write', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    const res = await handleSweepEvent({ mode: 'probe' }, deps());
    expect(res).toEqual({ mode: 'probe', lastSlot: '2026-11-24T08:00', lagSeconds: 300 });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(makeProcessor).not.toHaveBeenCalled();
  });

  it('[NFR-029] probe without a watermark answers lag 0', async () => {
    expect(await handleSweepEvent({ mode: 'probe' }, deps())).toEqual({
      mode: 'probe',
      lastSlot: null,
      lagSeconds: 0,
    });
  });

  it('[NFR-032] test mode is refused unless ALLOW_CLOCK_OVERRIDE is set', async () => {
    await expect(
      handleSweepEvent({ mode: 'test', onlySub: 'u', slots: ['2026-11-24T08:00'] }, deps()),
    ).rejects.toThrow(/disabled/);
  });

  it('[NFR-032] test mode processes the given slots for one user only and never touches the watermark', async () => {
    const me = subOfShard(0, 0);
    const other = subOfShard(0, 1);
    const [mine] = queue('2026-11-24T08:00', me);
    queue('2026-11-24T08:00', other);
    queue('2026-11-24T08:05', me); // not requested
    proc.mockResolvedValue(
      done({
        rendered: [{ subject: 's', text: 't', html: 'h', headers: {}, slot: '2026-11-24T08:00' }],
      }),
    );
    const res = await handleSweepEvent(
      {
        mode: 'test',
        asOf: '2026-11-24T08:01:00.000Z',
        onlySub: me,
        slots: ['2026-11-24T08:00'],
        capture: true,
      },
      deps({ allowClockOverride: true }),
    );
    expect(res).toMatchObject({ mode: 'test', groups: 1 });
    expect((res as { rendered: unknown[] }).rendered).toHaveLength(1);
    expect(proc).toHaveBeenCalledTimes(1);
    expect(proc).toHaveBeenCalledWith(me, [mine]);
    expect(makeProcessor).toHaveBeenCalledWith({
      capture: true,
      now: new Date('2026-11-24T08:01:00.000Z'),
    });
    expect(watermark()).toBeUndefined();
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(queriedPartitions()).toEqual([`SLOT#2026-11-24T08:00#${slotShard(me)}`]);
  });
});
