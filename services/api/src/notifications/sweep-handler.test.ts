// Tests of the sweep Lambda entry [NFR-029] [NFR-032] (CL-28).
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { FakeTable } from './fake-table.ts';
import type * as Doses from '../reminders/doses.ts';
import { DOSE_SERIES } from '../reminders/test-helpers.ts';
import { CLOCK, SUB, seedDose, seedPet, seedProfile } from './scenario.ts';
import { createSweepDeps, handler, parseSweepEvent } from './sweep-handler.ts';
import { DOSE_CHAIN_MARKER, processUserGroup, type SenderDeps } from './sender.ts';

const advanceDoseChain = vi.hoisted(() => vi.fn());
vi.mock('../reminders/doses.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Doses>()),
  advanceDoseChain,
}));

const ddb = mockClient(DynamoDBDocumentClient);
let table: FakeTable;

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  table = new FakeTable();
  table.install(ddb);
  vi.unstubAllEnvs();
});
afterEach(() => expectAllCommandsSafe(ddb));

describe('sweep handler', () => {
  it('[NFR-029] an empty scheduler event is a run; probe and test events are parsed', () => {
    expect(parseSweepEvent({})).toEqual({});
    expect(parseSweepEvent(undefined)).toEqual({});
    expect(parseSweepEvent({ mode: 'probe' })).toEqual({ mode: 'probe' });
    expect(
      parseSweepEvent({
        mode: 'test',
        onlySub: 'abc-123',
        slots: ['2026-11-24T08:00'],
        capture: true,
      }),
    ).toMatchObject({ mode: 'test', onlySub: 'abc-123' });
  });

  it.each([
    [{ mode: 'nope' }],
    [{ mode: 'test', onlySub: 'u', slots: ['2026-11-24 08:00'] }],
    [{ mode: 'test', onlySub: 'u', slots: [] }],
    [{ mode: 'test', onlySub: 'a#b', slots: ['2026-11-24T08:00'] }],
    [{ mode: 'test', onlySub: 'u', slots: ['2026-11-24T08:00'], asOf: 'yesterday' }],
  ])('[NFR-032] rejects the invalid event %j', (event) => {
    expect(() => parseSweepEvent(event)).toThrow();
  });

  it('[NFR-032] ALLOW_CLOCK_OVERRIDE is read from the environment (dev only)', () => {
    expect(createSweepDeps('r').allowClockOverride).toBe(false);
    vi.stubEnv('ALLOW_CLOCK_OVERRIDE', 'true');
    expect(createSweepDeps('r').allowClockOverride).toBe(true);
  });

  it('[NFR-029] the probe event answers through the handler', async () => {
    table.put({ PK: 'SYS#JOBS', SK: 'notification-sweep', lastSlot: '2020-01-01T00:00' });
    const res = (await handler({ mode: 'probe' }, { awsRequestId: 'r1' })) as {
      lastSlot: string;
      lagSeconds: number;
    };
    expect(res.lastSlot).toBe('2020-01-01T00:00');
    expect(res.lagSeconds).toBeGreaterThan(900);
  });

  it('[NFR-032] a test event is refused in an environment without the override', async () => {
    await expect(
      handler({ mode: 'test', onlySub: 'u', slots: ['2026-11-24T08:00'] }, { awsRequestId: 'r1' }),
    ).rejects.toThrow(/disabled/);
  });
});

describe('[FR-071] dose chain registration (T013)', () => {
  it('[FR-071] loading the sweep handler registers the dose chain: the sender advances it after a dose', async () => {
    advanceDoseChain.mockReset().mockResolvedValue({ outcome: 'ended' });
    seedProfile(table);
    seedPet(table);
    const e = seedDose(table);
    const deps: SenderDeps = {
      mailer: { deliver: vi.fn() },
      getEmail: () => Promise.resolve(undefined),
      now: () => CLOCK,
      config: { webBase: '', apiBase: '', env: 'dev' },
      groupPace: () => Promise.resolve(),
      sendPace: () => Promise.resolve(),
    };
    await processUserGroup(SUB, [e.SK], deps);
    expect(advanceDoseChain).toHaveBeenCalledWith(
      expect.objectContaining({ sub: SUB, seriesId: DOSE_SERIES, seq: 1 }),
    );
    expect(DOSE_CHAIN_MARKER).toBe('notifications.dose-chain-hook');
  });
});
