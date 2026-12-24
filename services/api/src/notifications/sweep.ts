// Notification sweep (CL-18, CL-28, data-model 2.8 and 5.4, T002 F-05 F-09) [FR-101] [FR-102] [FR-107] [NFR-006]
// [NFR-029]. EventBridge Scheduler `rate(5 minutes)` runs it; it takes a lease on `SYS#JOBS/notification-sweep`
// and processes the slots in `(max(lastSlot, now - 24 h), slotFloor(now)]`, oldest first, for every shard of GSI2
// (`SLOT#<slot>#<shard>`, paginated). Entries are grouped by user (a user split across two pages is merged, F-05) and
// each group goes to the sender. The watermark advances one slot at a time (`lastSlot = :old`) and never past a slot
// that is not fully processed. A run stops at the 240 s budget (the rest is left for the next run).
//
// Modes: `run` (default, the schedule), `probe` (read the watermark: `{ lastSlot, lagSeconds }`, no side effect)
// and, dev only (`ALLOW_CLOCK_OVERRIDE=true`), `test` (`{ asOf, onlySub, slots[], capture }`: given slots, one user,
// the watermark and the lease untouched, rendered emails returned instead of SES calls).
//
// Errors that feed the CD-2 alarm (thrown after the lease is released): `NotificationBacklogError`
// (`lastSlot < slotFloor(now - 15 min)`), `StuckSendingError` (a `sending` marker older than 15 minutes) and the
// first error of a group that failed. A slot with a group that failed or whose email is in flight is not advanced.
// Nothing about users is logged except counts.
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ATTR,
  MAIN_INDEX,
  SLOT_SHARDS,
  SWEEP_CATCH_UP_HOURS,
  gsi2,
  keys,
  slotFloor,
  slotShard,
  slotToDate,
  slotsBetween,
  slotSeg,
} from '@truffe-pet-health/shared/model/keys';
import { conditionFailedItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import type { GroupResult, RenderedCapture } from './sender.ts';

export const SWEEP_BUDGET_MS = 240_000;
export const LEASE_SECONDS = 270;
export const BACKLOG_MS = 15 * 60_000;
const SLOT_MS = 5 * 60_000;
const USER_PREFIX = 'USER#';

export class NotificationBacklogError extends Error {
  constructor(public readonly lastSlot: string | undefined) {
    super('Notification sweep is behind: lastSlot is more than 15 minutes old');
    this.name = 'NotificationBacklogError';
  }
}

export class StuckSendingError extends Error {
  constructor(public readonly count: number) {
    super('An email marker has been in `sending` for more than 15 minutes');
    this.name = 'StuckSendingError';
  }
}

export class SweepGroupError extends Error {
  constructor(options: { cause: unknown }) {
    super('A notification group failed; its slot was not advanced', options);
    this.name = 'SweepGroupError';
  }
}

export class LeaseLostError extends Error {
  constructor() {
    super('The sweep lease was lost');
    this.name = 'LeaseLostError';
  }
}

export type SweepEvent =
  | { mode?: 'run' }
  | { mode: 'probe' }
  | { mode: 'test'; asOf?: string; onlySub: string; slots: string[]; capture?: boolean };

export type GroupProcessor = (sub: string, sks: readonly string[]) => Promise<GroupResult>;

export interface SweepDeps {
  /** Builds the sender call. Test mode asks for capture and a fixed clock. */
  makeProcessor: (options: { capture: boolean; now?: Date }) => GroupProcessor;
  now: () => Date;
  /** Request id of the invocation: the lease owner. */
  owner: string;
  /** `ALLOW_CLOCK_OVERRIDE === 'true'` (dev only). */
  allowClockOverride: boolean;
  budgetMs?: number;
  /** GSI2 page size (`Limit`); unset = DynamoDB default. */
  pageSize?: number;
  /** Elapsed milliseconds since the start of the invocation (injectable). */
  elapsedMs?: () => number;
}

export interface RunSummary {
  mode: 'run';
  skipped?: 'lease_held';
  lastSlot: string | undefined;
  slotsAdvanced: number;
  groups: number;
  stoppedByBudget: boolean;
}

export interface ProbeSummary {
  mode: 'probe';
  lastSlot: string | null;
  lagSeconds: number;
}

export interface TestSummary {
  mode: 'test';
  groups: number;
  rendered: RenderedCapture[];
}

const wmKey = () => keys.sweepWatermark();

// ---------------------------------------------------------------------------
// Watermark and lease (2.8)
// ---------------------------------------------------------------------------

interface Lease {
  taken: boolean;
  lastSlot: string | undefined;
}

async function takeLease(deps: SweepDeps, now: Date): Promise<Lease> {
  const until = new Date(now.getTime() + LEASE_SECONDS * 1000).toISOString();
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: wmKey(),
        UpdateExpression:
          'SET #lu = :until, #lo = :me, runAt = :now, #et = if_not_exists(#et, :et)',
        ConditionExpression: 'attribute_not_exists(#lu) OR #lu < :now',
        ExpressionAttributeNames: {
          '#lu': 'leaseUntil',
          '#lo': 'leaseOwner',
          '#et': ATTR.ENTITY_TYPE,
        },
        ExpressionAttributeValues: {
          ':until': until,
          ':me': deps.owner,
          ':now': now.toISOString(),
          ':et': 'SweepWatermark',
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    const last: unknown = out.Attributes?.lastSlot;
    return { taken: true, lastSlot: typeof last === 'string' ? last : undefined };
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'ConditionalCheckFailedException') throw error;
    const last = conditionFailedItem(error)?.lastSlot;
    return { taken: false, lastSlot: typeof last === 'string' ? last : undefined };
  }
}

async function advance(
  deps: SweepDeps,
  now: Date,
  from: string | undefined,
  slot: string,
): Promise<void> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: wmKey(),
        UpdateExpression: 'SET lastSlot = :slot, runAt = :now ADD #v :one',
        ConditionExpression:
          from === undefined
            ? 'attribute_not_exists(lastSlot) AND #lo = :me'
            : 'lastSlot = :old AND #lo = :me',
        ExpressionAttributeNames: { '#lo': 'leaseOwner', '#v': ATTR.VERSION },
        ExpressionAttributeValues: {
          ':slot': slot,
          ':now': now.toISOString(),
          ':one': 1,
          ':me': deps.owner,
          ...(from === undefined ? {} : { ':old': from }),
        },
      }),
    );
  } catch (error) {
    if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
      throw new LeaseLostError();
    }
    throw error;
  }
}

async function release(deps: SweepDeps): Promise<void> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: wmKey(),
        UpdateExpression: 'REMOVE #lu',
        ConditionExpression: '#lo = :me',
        ExpressionAttributeNames: { '#lu': 'leaseUntil', '#lo': 'leaseOwner' },
        ExpressionAttributeValues: { ':me': deps.owner },
      }),
    );
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'ConditionalCheckFailedException') throw error;
  }
}

const isBehind = (lastSlot: string | undefined, now: Date): boolean =>
  lastSlot !== undefined && lastSlot < slotFloor(new Date(now.getTime() - BACKLOG_MS));

// ---------------------------------------------------------------------------
// Reading a slot (AP-20)
// ---------------------------------------------------------------------------

interface SlotState {
  groups: number;
  held: boolean;
  stuck: number;
  failure: unknown;
  complete: boolean;
}

/**
 * Walks one GSI2 partition. The partition is sorted by `<sub>#`, so one user's entries are contiguous, but a page
 * boundary can split them: the last group of a page stays open and is merged with the start of the next page (F-05).
 */
async function walkPartition(
  deps: SweepDeps,
  process: GroupProcessor,
  partition: string,
  state: SlotState,
  userPrefix?: string,
): Promise<void> {
  const elapsed = deps.elapsedMs ?? (() => 0);
  const budget = deps.budgetMs ?? SWEEP_BUDGET_MS;
  let open: { sub: string; sks: string[] } | undefined;

  const flush = async (): Promise<void> => {
    if (open === undefined) return;
    const group = open;
    open = undefined;
    if (elapsed() > budget) {
      state.complete = false; // stop before the next group, mid-slot is safe (5.4)
      return;
    }
    state.groups += 1;
    try {
      const res = await process(group.sub, group.sks);
      if (res.stuck) state.stuck += 1;
      else if (res.status === 'in_flight') state.held = true;
    } catch (error) {
      state.failure ??= error;
      logger.error('group failed', {
        event: 'SweepGroupFailed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  };

  let startKey: Record<string, unknown> | undefined;
  do {
    if (elapsed() > budget) {
      state.complete = false;
      return;
    }
    const res = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.GSI2,
        KeyConditionExpression:
          userPrefix === undefined ? 'GSI2PK = :pk' : 'GSI2PK = :pk AND begins_with(GSI2SK, :u)',
        ExpressionAttributeValues: {
          ':pk': partition,
          ...(userPrefix === undefined ? {} : { ':u': userPrefix }),
        },
        ...(deps.pageSize === undefined ? {} : { Limit: deps.pageSize }),
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of res.Items ?? []) {
      const pk = String(item.PK);
      const sub = pk.slice(USER_PREFIX.length);
      if (open !== undefined && open.sub !== sub) {
        await flush();
        if (!state.complete) return;
      }
      open ??= { sub, sks: [] };
      open.sks.push(String(item.SK));
    }
    startKey = res.LastEvaluatedKey;
  } while (startKey !== undefined);
  await flush();
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

export async function runSweep(deps: SweepDeps): Promise<RunSummary> {
  const now = deps.now();
  const lease = await takeLease(deps, now);
  if (!lease.taken) {
    // The backlog check still runs on the held item, so a sweep that keeps failing inside its lease alarms (5.4).
    if (isBehind(lease.lastSlot, now)) throw new NotificationBacklogError(lease.lastSlot);
    logger.info('sweep skipped', { event: 'SweepRun', skipped: 'lease_held' });
    return {
      mode: 'run',
      skipped: 'lease_held',
      lastSlot: lease.lastSlot,
      slotsAdvanced: 0,
      groups: 0,
      stoppedByBudget: false,
    };
  }

  const process = deps.makeProcessor({ capture: false });
  const current = slotFloor(now);
  const windowStart = slotFloor(new Date(now.getTime() - SWEEP_CATCH_UP_HOURS * 3_600_000));
  // First run: no back-fill (global model section 15): the slots start at the current one.
  const seed = slotFloor(new Date(now.getTime() - SLOT_MS));
  let lastSlot = lease.lastSlot;
  const from = [lastSlot ?? seed, windowStart].reduce((a, b) => (a > b ? a : b));

  let groups = 0;
  let advanced = 0;
  let stoppedByBudget = false;
  let stuck = 0;
  let failure: unknown;
  try {
    for (const slot of slotsBetween(from, current)) {
      const state: SlotState = {
        groups: 0,
        held: false,
        stuck: 0,
        failure: undefined,
        complete: true,
      };
      for (let shard = 0; shard < SLOT_SHARDS && state.complete; shard += 1) {
        await walkPartition(deps, process, gsi2.slotPartition(slot, shard), state);
      }
      groups += state.groups;
      stuck += state.stuck;
      failure ??= state.failure;
      if (!state.complete) {
        stoppedByBudget = true;
        break;
      }
      if (state.failure !== undefined || state.held) break; // never advance past an unfinished slot
      await advance(deps, deps.now(), lastSlot, slot);
      lastSlot = slot;
      advanced += 1;
    }
  } finally {
    await release(deps);
  }

  logger.info('sweep run', {
    event: 'SweepRun',
    lastSlot,
    slotsAdvanced: advanced,
    groups,
    stoppedByBudget,
    stuck,
  });
  if (failure !== undefined) throw new SweepGroupError({ cause: failure });
  if (stuck > 0) throw new StuckSendingError(stuck);
  if (isBehind(lastSlot, deps.now())) throw new NotificationBacklogError(lastSlot);
  return { mode: 'run', lastSlot, slotsAdvanced: advanced, groups, stoppedByBudget };
}

export async function probeSweep(deps: SweepDeps): Promise<ProbeSummary> {
  const now = deps.now();
  const out = await getDocClient().send(
    new GetCommand({ TableName: mainTableName(), Key: wmKey(), ConsistentRead: true }),
  );
  const last: unknown = out.Item?.lastSlot;
  if (typeof last !== 'string') return { mode: 'probe', lastSlot: null, lagSeconds: 0 };
  const lag = slotToDate(slotFloor(now)).getTime() - slotToDate(last).getTime();
  return { mode: 'probe', lastSlot: last, lagSeconds: Math.max(0, Math.round(lag / 1000)) };
}

export async function testSweep(
  deps: SweepDeps,
  event: Extract<SweepEvent, { mode: 'test' }>,
): Promise<TestSummary> {
  if (!deps.allowClockOverride) throw new Error('Sweep test mode is disabled in this environment');
  const asOf = event.asOf === undefined ? deps.now() : new Date(event.asOf);
  const process = deps.makeProcessor({ capture: event.capture !== false, now: asOf });
  const rendered: RenderedCapture[] = [];
  const state: SlotState = { groups: 0, held: false, stuck: 0, failure: undefined, complete: true };
  const capturing: GroupProcessor = async (sub, sks) => {
    const res = await process(sub, sks);
    rendered.push(...res.rendered);
    return res;
  };
  for (const slot of [...event.slots].map((s) => slotSeg(s)).sort()) {
    await walkPartition(
      deps,
      capturing,
      gsi2.slotPartition(slot, slotShard(event.onlySub)),
      state,
      `${event.onlySub}#`,
    );
  }
  if (state.failure !== undefined) throw new SweepGroupError({ cause: state.failure });
  return { mode: 'test', groups: state.groups, rendered };
}

export async function handleSweepEvent(
  event: SweepEvent,
  deps: SweepDeps,
): Promise<RunSummary | ProbeSummary | TestSummary> {
  if (event.mode === 'probe') return probeSweep(deps);
  if (event.mode === 'test') return testSweep(deps, event);
  return runSweep(deps);
}
