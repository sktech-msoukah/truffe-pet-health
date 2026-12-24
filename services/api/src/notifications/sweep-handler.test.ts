// Tests of the sweep Lambda entry [NFR-029] [NFR-032] (CL-28).
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { FakeTable } from './fake-table.ts';
import { createSweepDeps, handler, parseSweepEvent } from './sweep-handler.ts';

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
