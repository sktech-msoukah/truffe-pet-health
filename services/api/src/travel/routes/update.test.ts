// Tests of `PUT /v1/travel-plans/{tripId}` (010 CL-19, CL-20; T002 F-07, F-08, F-10) [US-054] [FR-158] [FR-164] [NFR-010]
// [NFR-034]. The evaluation and the 004 series module are stubbed; the table is the in-memory fake.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canceled } from '../../pets/test-helpers.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  BODY,
  HASH_A,
  HASH_B,
  MIA,
  OTHER_SUB,
  REX,
  SUB,
  TRIP,
  callerOf,
  ifMatch,
  kindOf,
  okEvaluation,
  petItem,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  txItems,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_PLAN_PATH } from '../paths.ts';

const evaluate = vi.hoisted(() => ({ evaluateTrip: vi.fn() }));
vi.mock('../evaluate.ts', () => evaluate);
const series = vi.hoisted(() => ({
  createSeries: vi.fn(),
  cancelSeries: vi.fn(),
  cancelSeriesByKey: vi.fn(),
  getSeriesItem: vi.fn(),
  querySeriesOfPet: vi.fn(),
}));
vi.mock('../../reminders/series.ts', () => series);

import update from './update.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = callerOf({ method: 'PUT', path: TRAVEL_PLAN_PATH, handler: update });
const URL = `/v1/travel-plans/${TRIP}`;
const SERIES = 'S'.repeat(26);

beforeEach(() => {
  setupPlanTest(ddb);
  vi.resetAllMocks();
  world.trips = [tripItem()];
  world.results = [resultItem('2026-12-09T08:00:00.000Z', HASH_A)];
  evaluate.evaluateTrip.mockResolvedValue(okEvaluation());
  series.getSeriesItem.mockResolvedValue(undefined);
  series.createSeries.mockResolvedValue({ seriesId: SERIES, replay: false, series: {} });
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('PUT /v1/travel-plans/{tripId}', () => {
  it('[FR-158] a rename: one Update, same hash so no new result, 200 with ETag v4', async () => {
    const res = await call(URL, { headers: ifMatch(3), body: { ...BODY, name: 'Nouveau nom' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v4"');
    expect(bodyOf(res)).toMatchObject({ name: 'Nouveau nom', version: 4 });
    expect(txItems().map(kindOf)).toEqual(['Update']);
    expect(JSON.stringify(world.txs)).not.toContain('NOTIF#');
  });

  it('[CL-19] [F-08] a changed last day moves the links; a changed result is stored with trigger update', async () => {
    evaluate.evaluateTrip.mockResolvedValue(okEvaluation({ resultHash: HASH_B }));
    const res = await call(URL, {
      headers: ifMatch(3),
      body: { ...BODY, returnDate: '2027-01-05' },
    });
    expect(res.statusCode).toBe(200);
    expect(txItems().map(kindOf)).toEqual(['Update', 'Delete', 'Put', 'Put']);
    expect((txItems()[3] as any).Put.Item).toMatchObject({ trigger: 'update', resultHash: HASH_B });
    expect(bodyOf(res)).toMatchObject({ returnDate: '2027-01-05' });
  });

  it('[F-07] an added pet is ConditionChecked (not deleting)', async () => {
    world.pets.set(MIA, petItem(MIA, { name: 'Mia' }));
    await call(URL, { headers: ifMatch(3), body: { ...BODY, petIds: [REX, MIA] } });
    expect(txItems().map(kindOf)).toEqual(['Update', 'Put', 'ConditionCheck']);
  });

  it('[CL-20] the entry date moved: an unchanged default series is cancelled by key and recreated', async () => {
    world.trips = [
      tripItem({ defaultReminder: { petId: REX, seriesId: SERIES, entryDate: '2026-12-30' } }),
    ];
    series.getSeriesItem.mockResolvedValue({ ownerId: SUB, state: 'active', version: 1 });
    evaluate.evaluateTrip.mockResolvedValue(okEvaluation({ at: '2027-01-12T10:00:00Z' }));
    const res = await call(URL, {
      headers: ifMatch(3),
      body: { ...BODY, entryDate: '2027-01-12', returnDate: '2027-01-20' },
    });
    expect(res.statusCode).toBe(200);
    expect(series.cancelSeriesByKey).toHaveBeenCalledWith({
      sub: SUB,
      petId: REX,
      seriesId: SERIES,
    });
    expect(series.cancelSeries).not.toHaveBeenCalled();
    expect(series.createSeries).toHaveBeenCalledTimes(1);
    expect((txItems()[0] as any).Update.ExpressionAttributeValues).toBeDefined();
  });

  it('[CL-20] a default series the user changed (version 2) is kept, never moved', async () => {
    world.trips = [
      tripItem({ defaultReminder: { petId: REX, seriesId: SERIES, entryDate: '2026-12-30' } }),
    ];
    series.getSeriesItem.mockResolvedValue({ ownerId: SUB, state: 'active', version: 2 });
    evaluate.evaluateTrip.mockResolvedValue(okEvaluation({ at: '2027-01-12T10:00:00Z' }));
    await call(URL, { headers: ifMatch(3), body: { ...BODY, entryDate: '2027-01-12' } });
    expect(series.cancelSeriesByKey).not.toHaveBeenCalled();
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  describe('[CR3-01] removed pets', () => {
    const deadline = (over: Record<string, unknown> = {}) => ({
      SK: `RSER#${'D'.repeat(26)}`,
      kind: 'trip_deadline',
      state: 'active',
      ownerId: SUB,
      sourceTripId: TRIP,
      ...over,
    });
    beforeEach(() => {
      world.pets.set(MIA, petItem(MIA, { name: 'Mia' }));
      world.trips = [tripItem({ petIds: [REX, MIA] })];
    });

    it('cancels the active trip_deadline series of this trip for the removed pet only', async () => {
      series.querySeriesOfPet.mockResolvedValue([
        deadline(),
        deadline({ SK: `RSER#${'E'.repeat(26)}`, sourceTripId: 'OTHERTRIP' }),
        deadline({ SK: `RSER#${'F'.repeat(26)}`, ownerId: OTHER_SUB }),
        deadline({ SK: `RSER#${'G'.repeat(26)}`, kind: 'trip' }),
        deadline({ SK: `RSER#${'H'.repeat(26)}`, state: 'cancelled' }),
      ]);
      series.cancelSeriesByKey.mockResolvedValue('cancelled');
      const res = await call(URL, { headers: ifMatch(3), body: { ...BODY, petIds: [REX] } });
      expect(res.statusCode).toBe(200);
      expect(series.querySeriesOfPet).toHaveBeenCalledTimes(1);
      expect(series.querySeriesOfPet).toHaveBeenCalledWith(MIA);
      expect(series.cancelSeriesByKey).toHaveBeenCalledTimes(1);
      expect(series.cancelSeriesByKey).toHaveBeenCalledWith({
        sub: SUB,
        petId: MIA,
        seriesId: 'D'.repeat(26),
      });
    });

    it('a failing cancel never fails the PUT', async () => {
      series.querySeriesOfPet.mockResolvedValue([deadline()]);
      series.cancelSeriesByKey.mockRejectedValue(new Error('boom'));
      const res = await call(URL, { headers: ifMatch(3), body: { ...BODY, petIds: [REX] } });
      expect(res.statusCode).toBe(200);
    });

    it('no pet removed: nothing is queried', async () => {
      await call(URL, { headers: ifMatch(3), body: { ...BODY, petIds: [REX, MIA], name: 'x' } });
      expect(series.querySeriesOfPet).not.toHaveBeenCalled();
    });
  });

  it('[NFR-034] a stale If-Match is 409 VERSION_CONFLICT with details.current', async () => {
    const res = await call(URL, { headers: ifMatch(2), body: { ...BODY, name: 'x' } });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { tripId: TRIP, version: 3 } },
    });
    expect(world.txs).toHaveLength(0);
  });

  it('[NFR-034] losing the race inside the transaction is also 409 with the current plan', async () => {
    world.txErrors.push(
      canceled([{ code: 'ConditionalCheckFailed', item: { ...tripItem(), version: 4 } }]),
    );
    const res = await call(URL, { headers: ifMatch(3), body: { ...BODY, name: 'x' } });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 4 } },
    });
  });

  it('[CL-19] a past trip is 409 RESOURCE_READ_ONLY trip_past', async () => {
    world.trips = [
      tripItem({ entryDate: '2026-12-01', returnDate: '2026-12-05', lastDay: '2026-12-05' }),
    ];
    const res = await call(URL, { headers: ifMatch(3), body: BODY });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'trip_past' },
    });
  });

  it('[CL-19] an identical body is 400 no_changes; no If-Match is 400', async () => {
    let res = await call(URL, { headers: ifMatch(3), body: BODY });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(bodyOf(res))).toContain('no_changes');
    res = await call(URL, { headers: {}, body: { ...BODY, name: 'x' } });
    expect(res.statusCode).toBe(400);
  });

  it('[NFR-010] another user trip and an unavailable pet are 404', async () => {
    world.trips = [{ ...tripItem(), PK: `USER#${OTHER_SUB}` }];
    expect(
      (await call(URL, { headers: ifMatch(3), body: { ...BODY, name: 'x' } })).statusCode,
    ).toBe(404);
    world.trips = [tripItem()];
    evaluate.evaluateTrip.mockResolvedValue({
      status: 'pet_unavailable',
      petId: MIA,
      reason: 'not_owner',
    });
    expect(
      (await call(URL, { headers: ifMatch(3), body: { ...BODY, name: 'x' } })).statusCode,
    ).toBe(404);
  });

  it('[FR-158] a new entry date in the past is 400 date_in_past', async () => {
    const res = await call(URL, {
      headers: ifMatch(3),
      body: { ...BODY, entryDate: '2026-12-01' },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(bodyOf(res))).toContain('date_in_past');
  });

  it('[NFR-011] over the write limit: 429', async () => {
    world.rateCount = 61;
    expect(
      (await call(URL, { headers: ifMatch(3), body: { ...BODY, name: 'x' } })).statusCode,
    ).toBe(429);
  });
});
