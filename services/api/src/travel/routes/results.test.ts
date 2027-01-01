// Tests of `GET /v1/travel-plans/{tripId}/results` (010 CL-12; AP-79, F-13) [FR-164] [FR-169] [NFR-010].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- untyped bodies */
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  HASH_A,
  HASH_B,
  OTHER_SUB,
  TRIP,
  callerOf,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_RESULTS_PATH } from '../paths.ts';
import results from './results.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = callerOf({ method: 'GET', path: TRAVEL_RESULTS_PATH, handler: results });
const URL = `/v1/travel-plans/${TRIP}/results`;

beforeEach(() => {
  setupPlanTest(ddb);
  world.trips = [tripItem()];
  world.results = [
    resultItem('2026-12-07T08:00:00.000Z', HASH_A),
    resultItem('2026-12-08T08:00:00.000Z', HASH_B),
    resultItem('2026-12-09T08:00:00.000Z', HASH_A),
  ];
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('GET /v1/travel-plans/{tripId}/results', () => {
  it('[FR-169] the stored results, newest first, each with its hash and trigger', async () => {
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    const items = (bodyOf(res) as any).items as { evaluatedAt: string; resultHash: string }[];
    expect(items.map((i) => i.evaluatedAt)).toEqual([
      '2026-12-09T08:00:00.000Z',
      '2026-12-08T08:00:00.000Z',
      '2026-12-07T08:00:00.000Z',
    ]);
    expect(items[0]).toMatchObject({
      trigger: 'create',
      resultHash: HASH_A,
      engineVersion: '1.1.0',
    });
  });

  it('[F-13] `before` is a bounded BETWEEN with Limit 11 and drops the item equal to before', async () => {
    const res = await call(URL, { query: { before: '2026-12-09T09:00:00+01:00' } });
    expect(res.statusCode).toBe(200);
    expect(((bodyOf(res) as any).items as unknown[]).length).toBe(2);
    const q = ddb.commandCalls(QueryCommand).at(-1)!.args[0].input;
    expect(q.KeyConditionExpression).toBe('#pk = :pk AND #sk BETWEEN :from AND :to');
    expect(q.ExpressionAttributeValues![':to']).toBe(`TRIP#${TRIP}#RES#2026-12-09T08:00:00.000Z`);
    expect(q.Limit).toBe(11);
  });

  it('[CR-10] a `before` without an offset is 400', async () => {
    expect((await call(URL, { query: { before: '2026-12-09T09:00:00' } })).statusCode).toBe(400);
  });

  it('[NFR-010] another user trip is 404', async () => {
    world.trips = [{ ...tripItem(), PK: `USER#${OTHER_SUB}` }];
    expect((await call(URL)).statusCode).toBe(404);
  });
});
