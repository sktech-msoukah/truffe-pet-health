// Tests of the publication fan-out (010 CL-18, plan D6, data-model AP-35, F-01) [FR-204] [FR-164] [NFR-034].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped mock inputs */
import {
  BatchGetCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  CatalogLagError,
  bucketMonth,
  parseFanoutEvent,
  runFanout,
  setFanoutDeps,
  startFanout,
  startFanoutOnce,
  type FanoutEvent,
} from './fanout.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const NOW = new Date('2026-12-31T10:00:00.000Z');
const VERSION = '2027.0001';

interface Row {
  PK: string;
  SK: string;
  GSI2PK: string;
  GSI2SK: string;
  lastDay: string;
  tripId: string;
  ownerId: string;
  entryDate: string;
  petIds: string[];
}
let rows: Row[] = [];
const invoked: { FunctionName: string; InvocationType: string; payload: FanoutEvent }[] = [];

const addTrips = (
  count: number,
  month: string,
  prefix: string,
  lastDay = month === '2026-12' ? '2026-12-31' : `${month}-15`,
): void => {
  for (let i = 0; i < count; i += 1) {
    const id = `${prefix}${String(i).padStart(4, '0')}`;
    rows.push({
      PK: `USER#u${id}`,
      SK: `TRIP#${id}`,
      GSI2PK: `TRIPMONTH#${month}`,
      GSI2SK: `2027-01-01T10:00:00Z#u${id}#${id}`,
      lastDay,
      tripId: id,
      ownerId: `u${id}`,
      entryDate: lastDay,
      petIds: ['p'],
    });
  }
};

const catalogWith = (ids: string[]) =>
  ({ published: ids.map((versionId) => ({ versionId })) }) as any;

let seen: string[] = [];
let sleeps: number[] = [];
const reevaluate = vi.fn((trip: any) => {
  seen.push(String(trip.tripId));
  return Promise.resolve({ status: 'stored', notified: trip.tripId.endsWith('0') } as any);
});

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.TRIP_REEVALUATOR_FUNCTION_NAME = 'trip-reevaluator-dev';
  rows = [];
  seen = [];
  sleeps = [];
  invoked.length = 0;
  reevaluate.mockClear();
  ddb.on(QueryCommand).callsFake((input: any) => {
    const pk = input.ExpressionAttributeValues[':pk'];
    const bucket = rows
      .filter((r) => r.GSI2PK === pk)
      .sort((a, b) => a.GSI2SK.localeCompare(b.GSI2SK) || a.SK.localeCompare(b.SK));
    const start = input.ExclusiveStartKey;
    const from = start === undefined ? 0 : bucket.findIndex((r) => r.SK === start.SK) + 1;
    const slice = bucket.slice(from, from + input.Limit);
    const last = slice.at(-1);
    const key = (r: Row) => ({ PK: r.PK, SK: r.SK, GSI2PK: r.GSI2PK, GSI2SK: r.GSI2SK });
    return {
      Items: slice.map(key),
      ...(from + input.Limit < bucket.length && last !== undefined
        ? { LastEvaluatedKey: key(last) }
        : {}),
    };
  });
  ddb.on(BatchGetCommand).callsFake((input: any) => {
    const [table, req] = Object.entries(input.RequestItems)[0] as [string, any];
    return {
      Responses: {
        [table]: req.Keys.map((k: any) => rows.find((r) => r.SK === k.SK)).filter(Boolean),
      },
    };
  });
  setFanoutDeps({
    now: () => NOW,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    lambda: {
      send: (command: any) => {
        invoked.push({
          FunctionName: command.input.FunctionName,
          InvocationType: command.input.InvocationType,
          payload: JSON.parse(Buffer.from(command.input.Payload).toString('utf8')),
        });
        return Promise.resolve({});
      },
    },
    readCatalog: () => Promise.resolve(catalogWith([VERSION])),
    reevaluate,
  });
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setFanoutDeps();
});

const first: FanoutEvent = {
  kind: 'fanout',
  versionId: VERSION,
  anchorMonth: '2026-12',
  monthIndex: -1,
  lastEvaluatedKey: null,
};

/** Follows the chain like the async invoke does. */
async function chain(start: FanoutEvent = first) {
  let next: FanoutEvent | undefined = start;
  const runs = [];
  while (next !== undefined) {
    runs.push(await runFanout(next));
    next = invoked.splice(0)[0]?.payload;
    if (runs.length > 100) throw new Error('chain does not end');
  }
  return runs;
}

describe('bucketMonth', () => {
  it('[FR-204] [CR-05] a negative index gives the previous months, across the year start', () => {
    expect(bucketMonth('2027-01', -1)).toBe('2026-12');
    expect(bucketMonth('2027-01-15', -13)).toBe('2025-12');
  });

  it('[FR-204] [F-01] month 0 to 36 after the current month, across the year end', () => {
    expect(bucketMonth('2026-12-31', 0)).toBe('2026-12');
    expect(bucketMonth('2026-12-31', 1)).toBe('2027-01');
    expect(bucketMonth('2026-12-31', 36)).toBe('2029-12');
    expect(bucketMonth('2026-01-05', 36)).toBe('2029-01');
  });
});

describe('startFanoutOnce (CR-06)', () => {
  it('[NFR-034] [CR-06] a conditional marker per version: the first call starts the chain, a redelivery does not', async () => {
    ddb
      .on(PutCommand)
      .resolvesOnce({})
      .rejectsOnce(Object.assign(new Error('exists'), { name: 'ConditionalCheckFailedException' }));
    expect(await startFanoutOnce(VERSION)).toBe(true);
    expect(await startFanoutOnce(VERSION)).toBe(false);
    expect(invoked).toHaveLength(1);
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.ConditionExpression).toBe('attribute_not_exists(PK) OR #ttl < :now');
    expect(put.Item!.PK).toBe(`USER#FANOUT#${VERSION}`);
    expect(put.Item!.expiresAt).toBe(Math.floor(NOW.getTime() / 1000) + 3_600);
  });

  it('[CR3-02] [NFR-034] an expired marker (TTL not yet swept) does not block: the condition compares expiresAt with now', async () => {
    ddb.on(PutCommand).resolves({});
    expect(await startFanoutOnce(VERSION)).toBe(true);
    const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
    expect(put.ExpressionAttributeNames).toEqual({ '#ttl': 'expiresAt' });
    expect(put.ExpressionAttributeValues).toEqual({ ':now': Math.floor(NOW.getTime() / 1000) });
    expect(invoked).toHaveLength(1);
  });

  it('[NFR-034] [CR-06] when the invoke fails the marker is removed so the retry can start the chain', async () => {
    ddb.on(PutCommand).resolves({});
    ddb.on(DeleteCommand).resolves({});
    setFanoutDeps({
      now: () => NOW,
      lambda: { send: () => Promise.reject(new Error('throttled')) },
    });
    await expect(startFanoutOnce(VERSION)).rejects.toThrow('throttled');
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[NFR-034] [CR2-03] a failed marker cleanup is logged and the invoke error is still thrown', async () => {
    ddb.on(PutCommand).resolves({});
    ddb.on(DeleteCommand).rejects(new Error('denied'));
    setFanoutDeps({
      now: () => NOW,
      lambda: { send: () => Promise.reject(new Error('throttled')) },
    });
    await expect(startFanoutOnce(VERSION)).rejects.toThrow('throttled');
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(1);
  });

  it('[NFR-034] [CR-06] a marker write failure other than the condition is rethrown, nothing is invoked', async () => {
    ddb.on(PutCommand).rejects(new Error('boom'));
    await expect(startFanoutOnce(VERSION)).rejects.toThrow('boom');
    expect(invoked).toHaveLength(0);
  });
});

describe('startFanout and the payload', () => {
  it('[FR-204] CL-18 starts one asynchronous chain: InvocationType Event, own function, cursor at the start', async () => {
    await startFanout(VERSION);
    expect(invoked).toEqual([
      { FunctionName: 'trip-reevaluator-dev', InvocationType: 'Event', payload: first },
    ]);
  });

  it('[FR-204] the payload is validated (strict, month index in range)', () => {
    expect(parseFanoutEvent(first)).toEqual(first);
    expect(() => parseFanoutEvent({ ...first, monthIndex: 38 })).toThrow();
    expect(() => parseFanoutEvent({ ...first, monthIndex: -2 })).toThrow();
    expect(() => parseFanoutEvent({ ...first, anchorMonth: '2026-13' })).toThrow();
    expect(() => parseFanoutEvent({ ...first, anchorMonth: undefined })).toThrow();
    expect(() => parseFanoutEvent({ ...first, extra: 1 })).toThrow();
    expect(() => parseFanoutEvent({ kind: 'fanout' })).toThrow();
  });
});

describe('runFanout', () => {
  it('[FR-204] [FR-164] a 250-trip fan-out continues itself in chunks of 100 and covers every trip once', async () => {
    addTrips(100, '2026-12', 'A');
    addTrips(100, '2027-05', 'B');
    addTrips(50, '2029-12', 'C'); // month index 36: the 37th bucket (F-01)
    const runs = await chain();
    expect(new Set(seen).size).toBe(250);
    expect(seen).toHaveLength(250);
    expect(runs.slice(0, -1).every((r) => r.continued)).toBe(true);
    expect(runs.at(-1)!.continued).toBe(false);
    expect(runs.reduce((n, r) => n + r.evaluated, 0)).toBe(250);
    expect(runs.reduce((n, r) => n + r.notified, 0)).toBe(25);
    expect(runs.slice(0, 2).map((r) => r.evaluated)).toEqual([100, 100]);
  });

  it('[FR-204] the first run stops after 100 trips and invokes itself with the cursor of the page', async () => {
    addTrips(250, '2026-12', 'A');
    const run = await runFanout(first);
    expect(run.evaluated).toBe(100);
    expect(run.continued).toBe(true);
    expect(invoked).toHaveLength(1);
    expect(invoked[0]!.InvocationType).toBe('Event');
    expect(invoked[0]!.payload).toMatchObject({
      kind: 'fanout',
      versionId: VERSION,
      anchorMonth: '2026-12',
      monthIndex: 0,
      lastEvaluatedKey: { SK: 'TRIP#A0099' },
    });
  });

  it('[FR-204] a forced continuation on the time budget resumes after the last processed trip', async () => {
    addTrips(30, '2026-12', 'A');
    let t = NOW.getTime();
    setFanoutDeps({
      now: () => new Date(t),
      sleep: () => Promise.resolve(),
      lambda: {
        send: (command: any) => {
          invoked.push({
            FunctionName: command.input.FunctionName,
            InvocationType: command.input.InvocationType,
            payload: JSON.parse(Buffer.from(command.input.Payload).toString('utf8')),
          });
          return Promise.resolve({});
        },
      },
      readCatalog: () => Promise.resolve(catalogWith([VERSION])),
      reevaluate: (trip: any) => {
        seen.push(String(trip.tripId));
        t += 30_000; // 30 s per trip
        return Promise.resolve({ status: 'unchanged' } as any);
      },
      budgetMs: 240_000,
    });
    const run = await runFanout(first);
    expect(run.continued).toBe(true);
    expect(seen.length).toBeLessThan(30);
    const cursor = invoked[0]!.payload.lastEvaluatedKey as any;
    expect(cursor.SK).toBe(`TRIP#${seen.at(-1)}`);
    // Resuming covers the rest, none twice.
    await chain(invoked.splice(0)[0]!.payload);
    expect(new Set(seen).size).toBe(30);
  });

  it('[FR-204] the catalogue lag waits 5 s between reads, at most 3 reads, then evaluates', async () => {
    addTrips(1, '2026-12', 'A');
    const reads = vi
      .fn()
      .mockResolvedValueOnce(catalogWith(['2026.0009']))
      .mockResolvedValueOnce(catalogWith(['2026.0009']))
      .mockResolvedValueOnce(catalogWith(['2026.0009', VERSION]));
    setFanoutDeps({
      now: () => NOW,
      sleep: (ms) => (sleeps.push(ms), Promise.resolve()),
      readCatalog: reads,
      reevaluate,
      lambda: { send: () => Promise.resolve({}) },
    });
    const run = await runFanout(first);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(reads).toHaveBeenCalledWith({ consistent: true });
    expect(sleeps).toEqual([5000, 5000]);
    expect(run.evaluated).toBe(1);
  });

  it('[FR-204] a catalogue that never shows the version fails the run (the async retry and the failure queue take over)', async () => {
    addTrips(1, '2026-12', 'A');
    setFanoutDeps({
      now: () => NOW,
      sleep: () => Promise.resolve(),
      readCatalog: () => Promise.resolve(catalogWith([])),
      reevaluate,
    });
    await expect(runFanout(first)).rejects.toBeInstanceOf(CatalogLagError);
    expect(reevaluate).not.toHaveBeenCalled();
  });

  it('[FR-164] past trips are skipped, a failing trip is counted and does not stop the chain', async () => {
    addTrips(3, '2026-12', 'A', '2026-12-31');
    addTrips(1, '2026-12', 'P', '2026-12-10');
    rows.at(-1)!.GSI2SK = '2026-01-01T10:00:00Z#x#P';
    reevaluate.mockImplementationOnce(() => Promise.reject(new Error('boom')));
    const run = await runFanout(first);
    expect(run.failed).toBe(1);
    expect(run.skipped).toBe(1);
    expect(run.evaluated).toBe(2);
    expect(seen).not.toContain('P0000');
  });

  it('[FR-204] an empty horizon finishes in one run without a continuation', async () => {
    const run = await runFanout(first);
    expect(run).toMatchObject({ evaluated: 0, continued: false });
    expect(invoked).toHaveLength(0);
    const queries = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input.ExpressionAttributeValues![':pk']);
    expect(queries).toHaveLength(39);
    expect(queries[0]).toBe('TRIPMONTH#2026-11');
    expect(queries.at(-1)).toBe('TRIPMONTH#2030-01');
  });

  it('[FR-164] [CR-05] a trip at lastDay = anchor + 37 months and one at anchor - 1 are reached; a past one is still skipped', async () => {
    addTrips(1, '2030-01', 'H', '2030-01-10'); // anchor + 37
    addTrips(1, '2026-11', 'L', '2026-12-31'); // anchor - 1 bucket, trip not past
    addTrips(1, '2026-11', 'Q', '2026-11-30'); // past
    await runFanout(first);
    expect(seen).toContain('H0000');
    expect(seen).toContain('L0000');
    expect(seen).not.toContain('Q0000');
  });

  it('[FR-204] [CR-02] a chain that crosses a UTC month boundary keeps its anchor and its cursor stays valid', async () => {
    addTrips(150, '2027-01', 'A', '2027-01-31');
    addTrips(10, '2027-02', 'B', '2027-02-15');
    let t = Date.parse('2027-01-31T23:59:50.000Z');
    const clock = () => new Date(t);
    setFanoutDeps({
      now: clock,
      sleep: () => Promise.resolve(),
      lambda: {
        send: (command: any) => {
          invoked.push({
            FunctionName: command.input.FunctionName,
            InvocationType: command.input.InvocationType,
            payload: JSON.parse(Buffer.from(command.input.Payload).toString('utf8')),
          });
          return Promise.resolve({});
        },
      },
      readCatalog: () => Promise.resolve(catalogWith([VERSION])),
      reevaluate,
    });
    await startFanout(VERSION);
    const start = invoked.splice(0)[0]!.payload;
    expect(start.anchorMonth).toBe('2027-01');
    const run1 = await runFanout(start);
    expect(run1.continued).toBe(true);
    t = Date.parse('2027-02-01T00:01:00.000Z'); // the continuation runs in the next UTC month
    const next = invoked.splice(0)[0]!.payload;
    expect(next.anchorMonth).toBe('2027-01');
    ddb.resetHistory();
    await chain(next);
    const queried = ddb
      .commandCalls(QueryCommand)
      .map((c) => c.args[0].input.ExpressionAttributeValues![':pk']);
    expect(queried[0]).toBe('TRIPMONTH#2027-01'); // resumed in the anchor's bucket, with the cursor
    expect(new Set(seen).size).toBe(160);
  });
});
