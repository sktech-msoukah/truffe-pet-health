// Tests of the trip reads (010 AP-33, AP-76, AP-79, T002 F-13) [FR-164] [NFR-004].
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  getLatestResult,
  getTrip,
  queryPastTrips,
  queryResultsHistory,
  queryUpcomingTrips,
} from './repository.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const SUB = 'sub-owner-0001';
const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1L2';
const P = `TRIP#${TRIP}#RES#`;
const at = (n: number): string => `2026-11-${String(10 + n).padStart(2, '0')}T08:00:00.000Z`;
const results = (ns: number[]) =>
  ns.map((n) => ({ PK: `USER#${SUB}`, SK: `${P}${at(n)}`, evaluatedAt: at(n) }));

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});
afterEach(() => expectAllCommandsSafe(ddb));

const input = () => ddb.commandCalls(QueryCommand).at(-1)!.args[0].input;

describe('getTrip (AP-76)', () => {
  it('[FR-164] GetItem strongly consistent on the trip key', async () => {
    ddb.on(GetCommand).resolves({ Item: { tripId: TRIP } });
    expect(await getTrip(SUB, TRIP)).toEqual({ tripId: TRIP });
    const i = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(i.Key).toEqual({ PK: `USER#${SUB}`, SK: `TRIP#${TRIP}` });
    expect(i.ConsistentRead).toBe(true);
  });

  it('[FR-164] returns undefined when absent', async () => {
    ddb.on(GetCommand).resolves({});
    expect(await getTrip(SUB, TRIP)).toBeUndefined();
  });
});

describe('queryResultsHistory (AP-79, F-13)', () => {
  it('[FR-164] without a cursor: begins_with, newest first, Limit 10', async () => {
    ddb.on(QueryCommand).resolves({ Items: results([3, 2, 1]) });
    const items = await queryResultsHistory(SUB, TRIP);
    expect(items).toHaveLength(3);
    expect(input()).toMatchObject({
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
      ScanIndexForward: false,
      Limit: 10,
    });
  });

  it('[F-13] before: SK BETWEEN the trip prefix AND prefix + before, Limit 11, never a bare SK <', async () => {
    ddb.on(QueryCommand).resolves({ Items: results([3, 2, 1]) });
    await queryResultsHistory(SUB, TRIP, '2026-11-13T09:00:00+01:00');
    const i = input();
    expect(i.KeyConditionExpression).toBe('#pk = :pk AND #sk BETWEEN :from AND :to');
    expect(i.KeyConditionExpression).not.toMatch(/#sk </);
    expect(i.ExpressionAttributeValues).toMatchObject({ ':from': P, ':to': `${P}${at(3)}` });
    expect(i.Limit).toBe(11);
  });

  it('[F-13] drops the item equal to before and keeps at most 10', async () => {
    ddb.on(QueryCommand).resolves({ Items: results([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) });
    const items = await queryResultsHistory(SUB, TRIP, at(11));
    expect(items).toHaveLength(10);
    expect(items[0]!.evaluatedAt).toBe(at(10));
  });

  it('[F-13] keeps 10 when before matches nothing and 11 come back', async () => {
    ddb.on(QueryCommand).resolves({ Items: results([10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]) });
    expect(await queryResultsHistory(SUB, TRIP, '2026-11-30T00:00:00Z')).toHaveLength(10);
  });

  it('[CR-10] refuses a cursor without an offset', async () => {
    await expect(queryResultsHistory(SUB, TRIP, '2026-11-13T09:00:00')).rejects.toThrow(RangeError);
  });
});

describe('getLatestResult (AP-80)', () => {
  it('[FR-164] Limit 1 newest first', async () => {
    ddb.on(QueryCommand).resolves({ Items: results([3]) });
    expect((await getLatestResult(SUB, TRIP))?.evaluatedAt).toBe(at(3));
    expect(input()).toMatchObject({ Limit: 1, ScanIndexForward: false });
  });
});

describe('trip lists (AP-33)', () => {
  it('[FR-164] upcoming: LSI1 range from today, all pages, sorted by entry instant', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({
        Items: [{ tripId: 'B', entryAtUtc: '2027-02-01T00:00:00Z' }],
        LastEvaluatedKey: { PK: 'x' },
      })
      .resolvesOnce({ Items: [{ tripId: 'A', entryAtUtc: '2027-01-01T00:00:00Z' }] });
    const items = await queryUpcomingTrips(SUB, '2026-12-31');
    expect(items.map((i) => i.tripId)).toEqual(['A', 'B']);
    const first = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(first.IndexName).toBe('LSI1');
    expect(first.ExpressionAttributeValues).toMatchObject({
      ':from': 'TRIP#2026-12-31',
      ':to': 'TRIP#~',
    });
  });

  it('[FR-164] past: the day before today, newest first, a page of 20 with the raw key', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ tripId: 'A' }], LastEvaluatedKey: { PK: 'k' } });
    const page = await queryPastTrips(SUB, '2026-12-31', { PK: 'start' });
    expect(page.lastEvaluatedKey).toEqual({ PK: 'k' });
    expect(input()).toMatchObject({
      ScanIndexForward: false,
      Limit: 20,
      ExclusiveStartKey: { PK: 'start' },
      ExpressionAttributeValues: { ':from': 'TRIP#0000', ':to': 'TRIP#2026-12-30#~' },
    });
  });

  it('[NFR-004] never issues a Scan', async () => {
    ddb.on(QueryCommand).resolves({ Items: [] });
    await queryUpcomingTrips(SUB, '2026-12-31');
    await queryPastTrips(SUB, '2026-12-31');
    expect(ddb.calls().every((c) => c.args[0].constructor.name === 'QueryCommand')).toBe(true);
  });
});
