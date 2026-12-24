// Notification sweep (CL-18, CL-28, data-model 2.8 and 5.4, T002 F-05 F-09) [FR-101] [FR-102] [FR-107] [NFR-006]
// [NFR-029]. EventBridge Scheduler `rate(5 minutes)` runs it; it takes a lease on `SYS#JOBS/notification-sweep`
// and processes the slots in `(max(lastSlot, now - 24 h), slotFloor(now)]`, oldest first, for every shard of GSI2
// (`SLOT#<slot>#<shard>`, paginated). Entries are grouped by user (a user split across two pages is merged, F-05) and
// each group goes to the sender. The watermark advances one slot at a time (`lastSlot = :old`). A run stops at the
// 240 s budget (the rest is left for the next run).
//
// (T038, 10.2, CR-02) The watermark never waits for ONE user. A group that throws is moved aside by `parkFailedGroup`
// (`groupFailures`, retried about 10 minutes later, `SENDER_ERROR` after 3 failures or after 24 h), and the slot goes
// on. A group whose email outcome is unknown is moved aside by the sender itself (never resent, `SES_UNKNOWN` once its
// marker is 15 minutes old). The slot is held only by a systemic failure: the circuit breaker (3 consecutive failing
// groups in the run: a dependency outage must not burn the tries of every user; the third group is not parked) or a
// park that itself fails. Test mode never parks.
// (CR-03) The first lease writes the seed `lastSlot = slotFloor(now - 5 min)` (`if_not_exists`), so a first run that
// fails still leaves a watermark and the first slot is not skipped by the next run.
//
// Modes: `run` (default, the schedule), `probe` (read the watermark: `{ lastSlot, lagSeconds }`, no side effect)
// and, dev only (`ALLOW_CLOCK_OVERRIDE=true`), `test` (`{ asOf, onlySub, slots[], capture }`: given slots, one user,
// the watermark and the lease untouched, rendered emails returned instead of SES calls).
//
// Errors that feed the CD-2 alarm (thrown after the lease is released), in this order: `SweepGroupError` (the breaker
// opened, a park failed, or an entry was finalised `SENDER_ERROR`; the cause is the group's error), then
// `StuckSendingError` (a group finalised `SES_UNKNOWN`), then `NotificationBacklogError`
// (`lastSlot < slotFloor(now - 15 min)`). A parked group that will be retried only logs `SweepGroupFailed` and counts
// `SweepGroupParked`; the terminal entries count `SenderErrorSkipped`. Nothing about users is logged except counts.
import { MetricUnit } from '@aws-lambda-powertools/metrics';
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
import { logger, metrics } from '../platform/logger.ts';
import {
  parkFailedGroup,
  type GroupResult,
  type ParkResult,
  type RenderedCapture,
} from './sender.ts';

export const SWEEP_BUDGET_MS = 240_000;
export const LEASE_SECONDS = 270;
export const BACKLOG_MS = 15 * 60_000;
/** Consecutive failing groups of one run that open the circuit breaker (10.2). */
export const SWEEP_BREAKER_FAILURES = 3;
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
    super('A notification group failed (breaker, park failure or SENDER_ERROR)', options);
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

/** Moves a failed group aside (10.2 A). `readPk` is the GSI2 partition the group was read from. */
export type GroupParker = (
  sub: string,
  sks: readonly string[],
  readPk: string,
  now: Date,
) => Promise<ParkResult>;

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
  /** Moves a group that threw aside (default `parkFailedGroup`, wired by the handler). Not used in test mode. */
  parkGroup?: GroupParker;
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

async function takeLease(deps: SweepDeps, now: Date, seed: string): Promise<Lease> {
  const until = new Date(now.getTime() + LEASE_SECONDS * 1000).toISOString();
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: wmKey(),
        UpdateExpression:
          'SET #lu = :until, #lo = :me, runAt = :now, #et = if_not_exists(#et, :et), lastSlot = if_not_exists(lastSlot, :seed)',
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
          ':seed': seed,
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

async function advance(deps: SweepDeps, now: Date, from: string, slot: string): Promise<void> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: wmKey(),
        UpdateExpression: 'SET lastSlot = :slot, runAt = :now ADD #v :one',
        ConditionExpression: 'lastSlot = :old AND #lo = :me',
        ExpressionAttributeNames: { '#lo': 'leaseOwner', '#v': ATTR.VERSION },
        ExpressionAttributeValues: {
          ':slot': slot,
          ':now': now.toISOString(),
          ':one': 1,
          ':me': deps.owner,
          ':old': from,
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
  /** The run must stop without advancing this slot: the circuit breaker opened, or a park failed (10.2). */
  halted: boolean;
  stuck: number;
  /** Groups moved aside for another try (they do not hold the slot). */
  parkedGroups: number;
  /** Entries finalised `SENDER_ERROR`. */
  senderErrors: number;
  /** First alarm-worthy cause: the group error of a breaker, a failed park or a `SENDER_ERROR`. */
  failure: unknown;
  complete: boolean;
}

/** State of the whole run, shared by the slots and shards. */
interface RunState {
  /** Groups that failed in a row; reset by every group that returns (circuit breaker, 10.2). */
  consecutiveFailures: number;
}

const newSlotState = (): SlotState => ({
  groups: 0,
  halted: false,
  stuck: 0,
  parkedGroups: 0,
  senderErrors: 0,
  failure: undefined,
  complete: true,
});

/**
 * Walks one GSI2 partition. The partition is sorted by `<sub>#`, so one user's entries are contiguous, but a page
 * boundary can split them: the last group of a page stays open and is merged with the start of the next page (F-05).
 */
async function walkPartition(
  deps: SweepDeps,
  process: GroupProcessor,
  partition: string,
  state: SlotState,
  run: RunState,
  /** Test mode passes false: a throw is recorded and the call fails at the end, no parking, no breaker. */
  park: boolean,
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
      run.consecutiveFailures = 0;
      if (res.stuck) state.stuck += 1;
    } catch (error) {
      logger.error('group failed', {
        event: 'SweepGroupFailed',
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      if (!park) {
        state.failure ??= error;
        return;
      }
      run.consecutiveFailures += 1;
      if (run.consecutiveFailures >= SWEEP_BREAKER_FAILURES) {
        // systemic outage: this group is NOT parked, the run stops without advancing the slot
        state.halted = true;
        state.failure ??= error;
        return;
      }
      try {
        const parked = await (deps.parkGroup ?? parkFailedGroup)(
          group.sub,
          group.sks,
          partition,
          deps.now(),
        );
        if (parked.parked > 0) {
          state.parkedGroups += 1;
          metrics.addMetric('SweepGroupParked', MetricUnit.Count, 1);
        }
        if (parked.finalised > 0) {
          state.senderErrors += parked.finalised;
          state.failure ??= error;
          metrics.addMetric('SenderErrorSkipped', MetricUnit.Count, parked.finalised);
        }
      } catch (parkError) {
        state.halted = true;
        state.failure ??= parkError;
        logger.error('park failed', {
          event: 'SweepGroupParkFailed',
          errorName: parkError instanceof Error ? parkError.name : 'UnknownError',
        });
      }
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
        if (!state.complete || state.halted) return;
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
  // First run: no back-fill (global model section 15): the slots start at the current one. The seed is persisted by
  // the lease itself (`if_not_exists`), so a first run that fails does not lose its first slot (CR-03).
  const seed = slotFloor(new Date(now.getTime() - SLOT_MS));
  const lease = await takeLease(deps, now, seed);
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
  let lastSlot: string = lease.lastSlot ?? seed;
  const from = [lastSlot, windowStart].reduce((a, b) => (a > b ? a : b));
  const run: RunState = { consecutiveFailures: 0 };

  let groups = 0;
  let advanced = 0;
  let stoppedByBudget = false;
  let stuck = 0;
  let parkedGroups = 0;
  let senderErrors = 0;
  let halted = false;
  let failure: unknown;
  try {
    for (const slot of slotsBetween(from, current)) {
      const state = newSlotState();
      for (let shard = 0; shard < SLOT_SHARDS && state.complete && !state.halted; shard += 1) {
        await walkPartition(deps, process, gsi2.slotPartition(slot, shard), state, run, true);
      }
      groups += state.groups;
      stuck += state.stuck;
      parkedGroups += state.parkedGroups;
      senderErrors += state.senderErrors;
      failure ??= state.failure;
      if (state.halted) {
        halted = true;
        break; // systemic failure: never advance past this slot
      }
      if (!state.complete) {
        stoppedByBudget = true;
        break;
      }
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
    parkedGroups,
    senderErrors,
    halted,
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
  const state = newSlotState();
  const run: RunState = { consecutiveFailures: 0 };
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
      run,
      false,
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
