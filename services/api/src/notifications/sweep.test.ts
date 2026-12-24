// Tests of the notification sweep (CL-18, CL-28, data-model 2.8 and 5.4, T002 F-05 F-09) [FR-101] [FR-102] [FR-107]
// [NFR-006] [NFR-029].
import { DynamoDBDocumentClient, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { gsi2, slotShard } from '@truffe-pet-health/shared/model/keys';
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

/** A pending entry in a slot (what GSI2 holds). */
const queue = (slot: string, sub: string, n = 1): string[] =>
  Array.from({ length: n }, (_, i) => {
    const sk = `NE#pet#series#00000${i + 1}#L000`;
    table.put({ PK: `USER#${sub}`, SK: `${sk}${slot}`, ...gsi2.slot(slot, sub, `${sk}${slot}`) });
    return `${sk}${slot}`;
  });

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
});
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
      .filter((c) => String(c.args[0].input.UpdateExpression).includes('lastSlot'));
    expect(advances).toHaveLength(2);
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

  it('[FR-107] a crash between slots: the processed slot is advanced, the failed one is not, the lease is released, the next run resumes', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T07:55' });
    const sub = subOfShard(0);
    queue('2026-11-24T08:00', sub);
    queue('2026-11-24T08:05', sub);
    proc.mockResolvedValueOnce(done()).mockRejectedValueOnce(new Error('boom'));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(SweepGroupError);
    expect(watermark()).toMatchObject({ lastSlot: '2026-11-24T08:00' });
    expect(watermark()!.leaseUntil).toBeUndefined();
    proc.mockReset().mockResolvedValue(done());
    const res = await handleSweepEvent({}, deps({ owner: 'req-2' }));
    expect(res).toMatchObject({ lastSlot: '2026-11-24T08:05', slotsAdvanced: 1 });
    expect(proc).toHaveBeenCalledTimes(1);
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
    proc.mockResolvedValue(done({ status: 'in_flight', stuck: true }));
    await expect(handleSweepEvent({}, deps())).rejects.toBeInstanceOf(StuckSendingError);
    expect(watermark()).toMatchObject({ lastSlot: '2026-11-24T08:05' });
    expect(watermark()!.leaseUntil).toBeUndefined();
  });

  it('[NFR-006] an email in flight (recent `sending`) holds its slot: not advanced, no error', async () => {
    table.put({ PK: WM[0], SK: WM[1], lastSlot: '2026-11-24T08:00' });
    queue('2026-11-24T08:05', subOfShard(0));
    proc.mockResolvedValue(done({ status: 'in_flight' }));
    const res = await handleSweepEvent({}, deps());
    expect(res).toMatchObject({ slotsAdvanced: 0 });
    expect(watermark()!.lastSlot).toBe('2026-11-24T08:00');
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
