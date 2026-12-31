// Log hygiene of the travel routes (010 CL-29) [NFR-014] [SC-m5] [SC-m9]: no trip name, pet name, entry date or rule text
// in any log line of the view, update and delete routes, and `TravelCheckFailed` carries codes only.
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  BODY,
  HASH_A,
  REX,
  TRIP,
  callerOf,
  captureLogs,
  ifMatch,
  okEvaluation,
  petItem,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_PLAN_PATH } from '../paths.ts';

const evaluate = vi.hoisted(() => ({ evaluateTrip: vi.fn() }));
vi.mock('../evaluate.ts', () => evaluate);
const series = vi.hoisted(() => ({
  createSeries: vi.fn(),
  cancelSeries: vi.fn(),
  cancelSeriesByKey: vi.fn(),
  cancelTripSeries: vi.fn(),
  getSeriesItem: vi.fn(),
}));
vi.mock('../../reminders/series.ts', () => series);

import get from './get.ts';
import remove from './delete.ts';
import update from './update.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const URL = `/v1/travel-plans/${TRIP}`;
const NAME = 'Trip-Secret-Name';
const PET = 'Rex-Secret-Name';

beforeEach(() => {
  setupPlanTest(ddb);
  vi.resetAllMocks();
  series.getSeriesItem.mockResolvedValue(undefined);
  series.cancelTripSeries.mockResolvedValue({ cancelledSeries: 0 });
  world.pets.set(REX, petItem(REX, { name: PET }));
  world.trips = [tripItem({ name: NAME })];
  world.results = [resultItem('2026-12-09T08:00:00.000Z', HASH_A)];
  evaluate.evaluateTrip.mockResolvedValue(okEvaluation());
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('travel routes log hygiene', () => {
  it('[NFR-014] [CL-29] view: no trip name, pet name, date or rule text in any log line', async () => {
    const logs = await captureLogs();
    const call = callerOf({ method: 'GET', path: TRAVEL_PLAN_PATH, handler: get });
    expect((await call(URL)).statusCode).toBe(200);
    evaluate.evaluateTrip.mockResolvedValue({
      status: 'pet_unavailable',
      petId: REX,
      reason: 'deleting',
    });
    expect((await call(URL)).statusCode).toBe(200);
    logs.expectClean(NAME, PET, '2026-12-30');
  });

  it('[SC-m9] [NFR-014] a view whose evaluation fails logs TravelCheckFailed with codes only', async () => {
    const logs = await captureLogs();
    const call = callerOf({ method: 'GET', path: TRAVEL_PLAN_PATH, handler: get });
    evaluate.evaluateTrip.mockResolvedValue({
      status: 'pet_unavailable',
      petId: REX,
      reason: 'deleting',
    });
    await call(URL);
    const line = logs.lines.find((l) => l.includes('TravelCheckFailed'));
    expect(line).toBeDefined();
    expect(line).toContain('pet_unavailable');
    expect(line).toContain('view');
    logs.expectClean(NAME, PET);
  });

  it('[NFR-014] [CL-29] update: no trip name, pet name, date or rule text in any log line', async () => {
    const logs = await captureLogs();
    const call = callerOf({ method: 'PUT', path: TRAVEL_PLAN_PATH, handler: update });
    const res = await call(URL, {
      headers: ifMatch(3),
      body: { ...BODY, name: 'New-Secret-Name' },
    });
    expect(res.statusCode).toBe(200);
    expect(logs.text()).toContain('TravelPlanUpdated');
    logs.expectClean(NAME, 'New-Secret-Name', PET, '2026-12-30');
  });

  it('[NFR-014] [CL-29] delete: no trip name, pet name, date or rule text in any log line', async () => {
    const logs = await captureLogs();
    const call = callerOf({ method: 'DELETE', path: TRAVEL_PLAN_PATH, handler: remove });
    expect((await call(URL, { headers: ifMatch(3) })).statusCode).toBe(204);
    expect(logs.text()).toContain('TravelPlanDeleted');
    logs.expectClean(NAME, PET, '2026-12-30');
  });
});
