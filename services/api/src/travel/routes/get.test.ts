// Tests of `GET /v1/travel-plans/{tripId}` (010 CL-15, CL-21; AP-76) [FR-164] [FR-171] [NFR-010]. The evaluation and the 004
// series module are stubbed; the table is the in-memory fake.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  HASH_A,
  HASH_B,
  OTHER_SUB,
  REX,
  SUB,
  TRIP,
  callerOf,
  kindOf,
  okEvaluation,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  txItems,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_PLAN_PATH } from '../paths.ts';
import { canceled } from '../../pets/test-helpers.ts';

const evaluate = vi.hoisted(() => ({ evaluateTrip: vi.fn() }));
vi.mock('../evaluate.ts', () => evaluate);
const series = vi.hoisted(() => ({
  createSeries: vi.fn(),
  cancelSeries: vi.fn(),
  getSeriesItem: vi.fn(),
}));
vi.mock('../../reminders/series.ts', () => series);

import get from './get.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = callerOf({ method: 'GET', path: TRAVEL_PLAN_PATH, handler: get });
const URL = `/v1/travel-plans/${TRIP}`;

beforeEach(() => {
  setupPlanTest(ddb);
  vi.resetAllMocks();
  series.getSeriesItem.mockResolvedValue(undefined);
  world.trips = [tripItem()];
  world.results = [resultItem('2026-12-09T08:00:00.000Z', HASH_A)];
  evaluate.evaluateTrip.mockResolvedValue(okEvaluation());
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('GET /v1/travel-plans/{tripId}', () => {
  it('[FR-164] [CL-15] an unchanged hash writes nothing and answers the fresh evaluation with the ETag', async () => {
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v3"');
    expect(res.headers?.['cache-control']).toBe('no-store');
    expect(bodyOf(res)).toMatchObject({
      tripId: TRIP,
      version: 3,
      result: { overall: 'action_needed' },
    });
    expect(world.txs).toHaveLength(0);
  });

  it('[FR-171] [CL-21] [SC-m2] a deadline reminder of the trip that no proposal matches is listed with matchesChecklist false', async () => {
    const outdated = 'A'.repeat(26);
    ddb
      .on(QueryCommand, { ExpressionAttributeValues: { ':pk': `PET#${REX}`, ':prefix': 'RSER#' } })
      .resolves({
        Items: [
          {
            PK: `PET#${REX}`,
            SK: `RSER#${outdated}`,
            ownerId: SUB,
            petId: REX,
            kind: 'trip_deadline',
            sourceTripId: TRIP,
            state: 'active',
            anchorDate: '2026-12-25',
            dueTime: '09:30',
          },
          {
            PK: `PET#${REX}`,
            SK: `RSER#${'F'.repeat(26)}`,
            ownerId: SUB,
            petId: REX,
            kind: 'trip_deadline',
            sourceTripId: 'another-trip',
            state: 'active',
            anchorDate: '2026-12-26',
          },
          {
            PK: `PET#${REX}`,
            SK: `RSER#${'G'.repeat(26)}`,
            ownerId: SUB,
            petId: REX,
            kind: 'trip_deadline',
            sourceTripId: TRIP,
            state: 'cancelled',
            anchorDate: '2026-12-27',
          },
        ],
      });
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as any).reminders).toEqual([
      {
        seriesId: outdated,
        petId: REX,
        kind: 'trip_deadline',
        dueDate: '2026-12-25',
        dueTime: '09:30',
        state: 'active',
        matchesChecklist: false,
      },
    ]);
  });

  it('[CL-12] [CL-15] a changed hash stores a result (trigger view, no notification) and bumps the ETag', async () => {
    evaluate.evaluateTrip.mockResolvedValue(okEvaluation({ resultHash: HASH_B }));
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v4"');
    expect(txItems().map(kindOf)).toEqual(['Update', 'ConditionCheck', 'Put']);
    expect((txItems()[2] as any).Put.Item).toMatchObject({ trigger: 'view', resultHash: HASH_B });
    expect(JSON.stringify(world.txs)).not.toContain('NOTIF#');
  });

  it('[CL-15] if the conditional store loses, the response still shows the fresh evaluation', async () => {
    evaluate.evaluateTrip.mockResolvedValue(okEvaluation({ resultHash: HASH_B }));
    const lost = () => canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]);
    world.txErrors.push(lost(), lost()); // the retry with the re-read trip loses too
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v3"');
  });

  it('[CL-19] a past trip is not evaluated again: its latest stored result is returned', async () => {
    world.trips = [
      tripItem({ entryDate: '2026-12-01', lastDay: '2026-12-05', returnDate: '2026-12-05' }),
    ];
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    expect(evaluate.evaluateTrip).not.toHaveBeenCalled();
    expect(bodyOf(res)).toMatchObject({ past: true, deadlineProposals: [] });
  });

  it('[F-16] a pet that became unavailable shows the stored result and stores nothing', async () => {
    evaluate.evaluateTrip.mockResolvedValue({
      status: 'pet_unavailable',
      petId: REX,
      reason: 'deleting',
    });
    const res = await call(URL);
    expect(res.statusCode).toBe(200);
    expect(world.txs).toHaveLength(0);
  });

  it('[NFR-010] another user trip and a missing trip are 404 (the key is the caller partition)', async () => {
    world.trips = [{ ...tripItem(), PK: `USER#${OTHER_SUB}` }];
    expect((await call(URL)).statusCode).toBe(404);
    expect((await call(`/v1/travel-plans/${'0'.repeat(26)}`)).statusCode).toBe(404);
    expect((await call('/v1/travel-plans/not-an-id')).statusCode).toBe(400);
  });
});
