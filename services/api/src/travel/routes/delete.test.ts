// Tests of `DELETE /v1/travel-plans/{tripId}` (010 CL-19, CL-20) [FR-164] [NFR-010] [NFR-034].
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canceled } from '../../pets/test-helpers.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  HASH_A,
  OTHER_SUB,
  REX,
  SUB,
  TRIP,
  callerOf,
  ifMatch,
  kindOf,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  txItems,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_PLAN_PATH } from '../paths.ts';

const series = vi.hoisted(() => ({
  createSeries: vi.fn(),
  cancelSeries: vi.fn(),
  cancelTripSeries: vi.fn(),
  getSeriesItem: vi.fn(),
}));
vi.mock('../../reminders/series.ts', () => series);

import remove from './delete.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = callerOf({ method: 'DELETE', path: TRAVEL_PLAN_PATH, handler: remove });
const URL = `/v1/travel-plans/${TRIP}`;

beforeEach(() => {
  setupPlanTest(ddb);
  vi.resetAllMocks();
  series.cancelTripSeries.mockResolvedValue({ cancelledSeries: 2 });
  world.trips = [tripItem()];
  world.results = [
    resultItem('2026-12-08T08:00:00.000Z', HASH_A),
    resultItem('2026-12-09T08:00:00.000Z', HASH_A),
  ];
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('DELETE /v1/travel-plans/{tripId}', () => {
  it('[CL-19] one transaction (trip, link, results, counter), then the trip series are cancelled; 204', async () => {
    const res = await call(URL, { headers: ifMatch(3) });
    expect(res.statusCode).toBe(204);
    expect(txItems().map(kindOf)).toEqual(['Delete', 'Delete', 'Delete', 'Delete', 'Update']);
    expect((txItems()[0] as any).Delete.ConditionExpression).toBe('#version = :v');
    expect(series.cancelTripSeries).toHaveBeenCalledWith(
      expect.objectContaining({ sub: SUB, tripId: TRIP, petIds: [REX] }),
    );
  });

  it('[NFR-034] a stale If-Match is 409 VERSION_CONFLICT with details.current, nothing deleted', async () => {
    const res = await call(URL, { headers: ifMatch(1) });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { tripId: TRIP } },
    });
    expect(world.txs).toHaveLength(0);
    expect(series.cancelTripSeries).not.toHaveBeenCalled();
  });

  it('[NFR-034] a version lost inside the transaction is 409; a trip gone meanwhile is 404', async () => {
    world.txErrors.push(
      canceled([{ code: 'ConditionalCheckFailed', item: { ...tripItem(), version: 5 } }]),
    );
    expect((await call(URL, { headers: ifMatch(3) })).statusCode).toBe(409);
    world.txErrors.push(canceled([{ code: 'ConditionalCheckFailed' }]));
    expect((await call(URL, { headers: ifMatch(3) })).statusCode).toBe(404);
  });

  it('[CL-19] a failed 004 cancel never undoes the delete', async () => {
    series.cancelTripSeries.mockRejectedValue(new Error('boom'));
    expect((await call(URL, { headers: ifMatch(3) })).statusCode).toBe(204);
  });

  it('[NFR-010] another user trip is 404 and nothing is written; a missing If-Match is 400', async () => {
    world.trips = [{ ...tripItem(), PK: `USER#${OTHER_SUB}` }];
    expect((await call(URL, { headers: ifMatch(3) })).statusCode).toBe(404);
    expect(world.txs).toHaveLength(0);
    world.trips = [tripItem()];
    expect((await call(URL, { headers: {} })).statusCode).toBe(400);
  });

  it('[NFR-011] over the write limit: 429', async () => {
    world.rateCount = 61;
    expect((await call(URL, { headers: ifMatch(3) })).statusCode).toBe(429);
  });
});
