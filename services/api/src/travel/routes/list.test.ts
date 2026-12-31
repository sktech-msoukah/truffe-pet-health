// Tests of `GET /v1/travel-plans` (010 CL-19; AP-33) [FR-164] [NFR-010] [NFR-004].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- untyped bodies */
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  OTHER_SUB,
  callerOf,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_PLANS_PATH } from '../paths.ts';
import list from './list.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = callerOf({ method: 'GET', path: TRAVEL_PLANS_PATH, handler: list });
const id = (n: number): string =>
  `01JDZ2B3C4D5E6F7G8H9J0K${String(100 + n).slice(-3)}`.slice(0, 26);
const upcoming = (n: number) => {
  const day = String((n % 28) + 1).padStart(2, '0');
  const month = n < 28 ? '2027-01' : '2027-02';
  return tripItem({
    tripId: id(n),
    SK: `TRIP#${id(n)}`,
    entryDate: `${month}-${day}`,
    lastDay: `${month}-${day}`,
    entryAtUtc: `${month}-${day}T10:00:00Z`,
    name: `Trip ${n}`,
  });
};

beforeEach(() => setupPlanTest(ddb));
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('GET /v1/travel-plans', () => {
  it('[FR-164] upcoming trips sorted by entry, with their latest summary and past false', async () => {
    world.trips = [upcoming(5), upcoming(2), upcoming(9)];
    const res = await call('/v1/travel-plans');
    expect(res.statusCode).toBe(200);
    const body = bodyOf(res) as any;
    expect(body.items.map((i: any) => i.name)).toEqual(['Trip 2', 'Trip 5', 'Trip 9']);
    expect(body.items[0]).toMatchObject({
      past: false,
      latest: { overall: 'action_needed' },
      version: 3,
    });
    expect(body.nextCursor).toBeNull();
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.IndexName).toBe('LSI1');
    expect(q.ExpressionAttributeValues![':from']).toBe('TRIP#2026-12-10');
  });

  it('[NFR-004] 25 upcoming trips: pages of 20 with an HMAC cursor, the second page has 5 and no cursor', async () => {
    world.trips = Array.from({ length: 25 }, (_v, n) => upcoming(n));
    const first = bodyOf(await call('/v1/travel-plans')) as any;
    expect(first.items).toHaveLength(20);
    expect(typeof first.nextCursor).toBe('string');
    const second = bodyOf(
      await call('/v1/travel-plans', { query: { cursor: first.nextCursor } }),
    ) as any;
    expect(second.items).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const names = [...first.items, ...second.items].map((i: any) => i.name);
    expect(new Set(names).size).toBe(25);
  });

  it('[NFR-010] a tampered cursor, or one of another scope, is 400 INVALID_CURSOR', async () => {
    world.trips = Array.from({ length: 25 }, (_v, n) => upcoming(n));
    const first = bodyOf(await call('/v1/travel-plans')) as any;
    let res = await call('/v1/travel-plans', { query: { cursor: `${first.nextCursor}x` } });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({ code: 'INVALID_CURSOR' });
    res = await call('/v1/travel-plans', { query: { scope: 'past', cursor: first.nextCursor } });
    expect(res.statusCode).toBe(400);
  });

  it('[FR-164] past trips, newest last day first, marked past', async () => {
    const past = (n: number, day: string) =>
      tripItem({
        tripId: id(n),
        SK: `TRIP#${id(n)}`,
        entryDate: day,
        lastDay: day,
        entryAtUtc: `${day}T10:00:00Z`,
        name: `Old ${n}`,
      });
    world.trips = [past(1, '2026-11-01'), past(2, '2026-12-05'), upcoming(3)];
    const res = await call('/v1/travel-plans', { query: { scope: 'past' } });
    const body = bodyOf(res) as any;
    expect(body.items.map((i: any) => i.name)).toEqual(['Old 2', 'Old 1']);
    expect(body.items[0].past).toBe(true);
  });

  it('[NFR-010] never lists another user trip; a bad scope is 400', async () => {
    world.trips = [{ ...upcoming(1), PK: `USER#${OTHER_SUB}` }];
    expect(((bodyOf(await call('/v1/travel-plans')) as any).items as unknown[]).length).toBe(0);
    expect((await call('/v1/travel-plans', { query: { scope: 'all' } })).statusCode).toBe(400);
  });
});
