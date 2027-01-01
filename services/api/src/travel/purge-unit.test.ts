// Tests of the pet purge unit `trips` (010, CL-26, AP-87, F-11) [FR-164] [NFR-019] [NFR-020].

import { S3Client } from '@aws-sdk/client-s3';
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import type { PetPurgeEvent } from '../pets/pet-purge-worker.ts';
import type { PurgeCtx } from '../platform/partition-purge.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { TRIPS_PURGE_UNIT_MARKER, purgeTripsUnit, registerTripsPurgeUnit } from './purge-unit.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const SUB = '5f0c0000-0000-4000-8000-000000005f60';
const PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const PET2 = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1L2';
const LINK = { PK: `PET#${PET}`, SK: `TRIPREF#2027-01-05#${TRIP}` };
const NOW = Date.parse('2026-12-01T00:00:00Z');

let clock = NOW;
const ctx = (): PurgeCtx => ({
  deadline: NOW + 45_000,
  nowMs: () => clock,
  sleep: () => Promise.resolve(),
  s3: new S3Client({}),
  deleted: 0,
});
const event: PetPurgeEvent = { sub: SUB, petId: PET, unit: 'trips' };
const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);

const trip = (extra: Record<string, unknown> = {}) => ({
  PK: `USER#${SUB}`,
  SK: `TRIP#${TRIP}`,
  petIds: [PET],
  version: 3,
  latest: { petOverall: { [PET]: 'pass', [PET2]: 'pass' } },
  ...extra,
});
const resKeys = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    PK: `USER#${SUB}`,
    SK: `TRIP#${TRIP}#RES#2026-11-${String(10 + i).padStart(2, '0')}T08:00:00.000Z`,
  }));

/** Fake table: the links of the pet (removed when a transaction deletes them), the trip and its results. */
function serve(opts: { trip?: Record<string, unknown> | undefined; results?: number }): void {
  let links = [LINK];
  let tripItem = opts.trip;
  const results = resKeys(opts.results ?? 1);
  ddb.on(GetCommand).callsFake(() => ({ Item: tripItem }));
  ddb.on(QueryCommand).callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
    const prefix = input.ExpressionAttributeValues[':prefix'];
    return prefix === 'TRIPREF#' ? { Items: links } : { Items: results };
  });
  ddb
    .on(TransactWriteCommand)
    .callsFake((input: { TransactItems: { Delete?: { Key: { SK: string } } }[] }) => {
      for (const it of input.TransactItems) {
        if (it.Delete?.Key.SK === LINK.SK) links = [];
        if (it.Delete?.Key.SK === `TRIP#${TRIP}`) tripItem = undefined;
      }
      return {};
    });
}

beforeEach(() => {
  ddb.reset();
  clock = NOW;
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('[FR-164] trips purge unit registration', () => {
  it('[NFR-019] registers the trips unit and returns the bundle marker', () => {
    const register = vi.fn().mockReturnValue(() => undefined);
    expect(registerTripsPurgeUnit(register)).toBe('travel.pet-purge-unit');
    expect(TRIPS_PURGE_UNIT_MARKER).toBe('travel.pet-purge-unit');
    expect(register).toHaveBeenCalledWith('trips', purgeTripsUnit);
  });
});

describe('[FR-164] [NFR-020] pet purge of trips (CL-26, AP-87)', () => {
  it('[FR-164] a two-pet trip keeps one pet: petIds, petOverall, anchored reminder and link in one transaction', async () => {
    serve({ trip: trip({ petIds: [PET, PET2], defaultReminder: { petId: PET, seriesId: 'S' } }) });
    await expect(purgeTripsUnit(ctx(), event)).resolves.toEqual({ done: true });
    expect(txs()).toHaveLength(1);
    const [update, del] = txs()[0]!;
    expect(update!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: `TRIP#${TRIP}` },
      ConditionExpression: '#version = :v AND contains(#petIds, :petId)',
      ExpressionAttributeValues: { ':v': 3, ':petId': PET, ':remaining': [PET2] },
    });
    expect(update!.Update!.UpdateExpression).toContain(
      'REMOVE #latest.#po.#pid, #latest.#hash, #dr',
    );
    expect(update!.Update!.ExpressionAttributeNames).toMatchObject({
      '#pid': PET,
      '#dr': 'defaultReminder',
    });
    expect(del!.Delete!.Key).toEqual(LINK);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
  });

  it('[CR-09] [NFR-019] the overall no longer includes the purged pet: worst of the remaining pets, hash removed for a re-evaluation', async () => {
    serve({
      trip: trip({
        petIds: [PET, PET2],
        latest: { overall: 'fail', resultHash: 'h', petOverall: { [PET]: 'fail', [PET2]: 'pass' } },
      }),
    });
    await purgeTripsUnit(ctx(), event);
    const u = txs()[0]![0]!.Update!;
    expect(u.UpdateExpression).toContain('#latest.#overall = :overall');
    expect(u.ExpressionAttributeValues).toMatchObject({ ':overall': 'pass' });
    expect(u.ExpressionAttributeNames).toMatchObject({
      '#overall': 'overall',
      '#hash': 'resultHash',
    });
    expect(u.UpdateExpression).toContain('REMOVE #latest.#po.#pid, #latest.#hash');
  });

  it('[CR-09] the worst remaining status wins (fail > cannot_determine > action_needed > pass)', async () => {
    serve({
      trip: trip({
        petIds: [PET, PET2, 'P3'],
        latest: {
          overall: 'fail',
          petOverall: { [PET]: 'fail', [PET2]: 'action_needed', P3: 'cannot_determine' },
        },
      }),
    });
    await purgeTripsUnit(ctx(), event);
    expect(txs()[0]![0]!.Update!.ExpressionAttributeValues).toMatchObject({
      ':overall': 'cannot_determine',
    });
  });

  it('[FR-164] a reminder anchored on another pet stays', async () => {
    serve({ trip: trip({ petIds: [PET2, PET], defaultReminder: { petId: PET2, seriesId: 'S' } }) });
    await purgeTripsUnit(ctx(), event);
    expect(txs()[0]![0]!.Update!.UpdateExpression).not.toContain('#dr');
  });

  it('[FR-164] [NFR-019] a one-pet trip is deleted with its results, link and counter in one transaction (F-11)', async () => {
    serve({ trip: trip(), results: 10 });
    await expect(purgeTripsUnit(ctx(), event)).resolves.toEqual({ done: true });
    expect(txs()).toHaveLength(1);
    const items = txs()[0]!;
    expect(items).toHaveLength(13);
    expect(items[0]!.Delete!.Key).toEqual({ PK: `USER#${SUB}`, SK: `TRIP#${TRIP}` });
    expect(items[1]!.Delete!.Key).toEqual(LINK);
    expect(items[2]!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
      UpdateExpression: 'ADD #tc :minus',
      ExpressionAttributeValues: { ':minus': -1 },
    });
    expect(items.slice(3).map((i) => i.Delete!.Key!.SK as string)).toEqual(
      resKeys(10).map((k) => k.SK),
    );
    expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.ConsistentRead).toBe(true);
  });

  it('[FR-164] results beyond the retained 10 (a drift) are batch-deleted first', async () => {
    serve({ trip: trip(), results: 12 });
    ddb.on(BatchWriteCommand).resolves({});
    await purgeTripsUnit(ctx(), event);
    const batch = ddb.commandCalls(BatchWriteCommand)[0]!.args[0].input.RequestItems!.main!;
    expect(batch).toHaveLength(2);
    expect(txs()[0]).toHaveLength(13);
  });

  it('[NFR-020] a second run is a no-op', async () => {
    serve({ trip: trip(), results: 2 });
    await purgeTripsUnit(ctx(), event);
    const before = txs().length;
    await expect(purgeTripsUnit(ctx(), event)).resolves.toEqual({ done: true });
    expect(txs()).toHaveLength(before);
  });

  it('[NFR-020] a missing trip (account purge ran) only deletes the link', async () => {
    serve({ trip: undefined });
    await expect(purgeTripsUnit(ctx(), event)).resolves.toEqual({ done: true });
    expect(txs()).toEqual([[{ Delete: { TableName: 'main', Key: LINK } }]]);
  });

  it('[NFR-020] a trip that no longer names the pet only deletes the link', async () => {
    serve({ trip: trip({ petIds: [PET2] }) });
    await purgeTripsUnit(ctx(), event);
    expect(txs()).toEqual([[{ Delete: { TableName: 'main', Key: LINK } }]]);
  });

  it('[FR-164] a lost version condition re-reads the trip and retries', async () => {
    serve({ trip: trip({ petIds: [PET, PET2] }) });
    const err = Object.assign(new Error('canceled'), {
      name: 'TransactionCanceledException',
      CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }],
    });
    const base = ddb.on(TransactWriteCommand);
    let calls = 0;
    base.callsFake(() => {
      calls += 1;
      if (calls === 1) throw err;
      return {};
    });
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [LINK] })
      .resolves({ Items: [] });
    await purgeTripsUnit(ctx(), event);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(2);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });

  it('[NFR-020] stops at the budget and returns a continuation', async () => {
    serve({ trip: trip() });
    clock = NOW + 50_000;
    const out = await purgeTripsUnit(ctx(), event);
    expect(out.done).toBe(false);
    expect(out.cursor).toBeDefined();
    expect(ddb.calls()).toHaveLength(0);
  });
});
