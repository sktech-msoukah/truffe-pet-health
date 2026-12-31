// Tests of `POST /v1/travel-plans` (010 CL-19, CL-20; T002 F-06, F-07, F-12) [US-054] [FR-158] [FR-164] [FR-169] [NFR-010]
// [NFR-011] [NFR-034]. The evaluation and the 004 `createSeries` are stubbed; the table is the in-memory fake.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and bodies */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalRequestHash } from '../../imports/repository.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { canceled } from '../../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import {
  BODY,
  HASH_A,
  KEY,
  NOW,
  REX,
  SUB,
  callerOf,
  captureLogs,
  idem,
  kindOf,
  okEvaluation,
  resultItem,
  setupPlanTest,
  teardownPlanTest,
  tripItem,
  txItems,
  world,
} from '../plan-test-helpers.ts';
import { TRAVEL_PLANS_PATH } from '../paths.ts';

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

import create from './create.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = callerOf({ method: 'POST', path: TRAVEL_PLANS_PATH, handler: create });
const TRIP_ID = idFromKey(SUB, 'trip', KEY);

beforeEach(() => {
  setupPlanTest(ddb);
  vi.resetAllMocks();
  evaluate.evaluateTrip.mockResolvedValue(okEvaluation());
  series.createSeries.mockImplementation((i: { idempotencyKey: string }) =>
    Promise.resolve({
      seriesId: idFromKey(SUB, 'reminder', i.idempotencyKey),
      replay: false,
      series: {},
    }),
  );
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownPlanTest();
});

describe('POST /v1/travel-plans', () => {
  it('[FR-164] [US-054] creates the plan: 201, ETag v1, one transaction, default reminder created', async () => {
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(201);
    expect(res.headers?.etag).toBe('"v1"');
    const view = bodyOf(res) as any;
    expect(view).toMatchObject({
      tripId: TRIP_ID,
      name: 'Irlande',
      version: 1,
      entryAt: '2026-12-30T10:00:00Z',
      latest: { overall: 'action_needed' },
      result: { overall: 'action_needed' },
      pets: [{ petId: REX, name: 'Rex' }],
    });
    expect(view.defaultReminder).toBeDefined();
    expect(world.txs).toHaveLength(1);
    expect(txItems().map(kindOf)).toEqual(['Put', 'Put', 'Put', 'Update', 'ConditionCheck']);
    const trip = (txItems()[0] as any).Put.Item;
    expect(trip.requestHash).toBe(canonicalRequestHash(BODY));
    expect(trip.defaultReminder).toMatchObject({ petId: REX, entryDate: '2026-12-30' });
    expect((txItems()[2] as any).Put.Item.trigger).toBe('create');
  });

  it('[FR-172] the default reminder: 20 days ahead keeps only the 7-day lead, key trip#<id>#default#<entryDate>', async () => {
    await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(series.createSeries).toHaveBeenCalledTimes(1);
    const input = series.createSeries.mock.calls[0]![0];
    expect(input).toMatchObject({
      sub: SUB,
      kind: 'trip',
      sourceTripId: TRIP_ID,
      idempotencyKey: `trip#${TRIP_ID}#default#2026-12-30`,
    });
    expect(input.body.leadDays).toEqual([7]);
  });

  it('[NFR-034] a replay (same key and body) gives 200 with Idempotent-Replay, writes nothing, creates the series again', async () => {
    world.trips = [
      tripItem({
        tripId: TRIP_ID,
        SK: `TRIP#${TRIP_ID}`,
        requestHash: canonicalRequestHash(BODY),
        defaultReminder: { petId: REX, seriesId: 'S'.repeat(26), entryDate: '2026-12-30' },
      }),
    ];
    world.results = [resultItem('2026-12-09T08:00:00.000Z', HASH_A, TRIP_ID)];
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['idempotent-replay']).toBe('true');
    expect(res.headers?.etag).toBe('"v3"');
    expect(world.txs).toHaveLength(0);
    expect(evaluate.evaluateTrip).not.toHaveBeenCalled();
    expect(series.createSeries).toHaveBeenCalledTimes(1); // F-12: idempotent by key
  });

  it('[F-06] the same Idempotency-Key with another body is 409 VERSION_CONFLICT idempotency_key_reused', async () => {
    world.trips = [tripItem({ tripId: TRIP_ID, SK: `TRIP#${TRIP_ID}`, requestHash: 'other' })];
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { reason: 'idempotency_key_reused' },
    });
  });

  it('[F-06] losing the race on the trip put reads ALL_OLD: same hash is a replay, another hash is 409', async () => {
    world.txErrors.push(
      canceled([
        {
          code: 'ConditionalCheckFailed',
          item: tripItem({ tripId: TRIP_ID, requestHash: canonicalRequestHash(BODY) }),
        },
      ]),
    );
    world.results = [resultItem('2026-12-09T08:00:00.000Z', HASH_A, TRIP_ID)];
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(200);
    world.txErrors.push(
      canceled([
        { code: 'ConditionalCheckFailed', item: tripItem({ tripId: TRIP_ID, requestHash: 'x' }) },
      ]),
    );
    const clash = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(clash.statusCode).toBe(409);
  });

  it('[FR-158] the 101st trip is 409 LIMIT_REACHED', async () => {
    world.txErrors.push(
      canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
        { code: 'None' },
      ]),
    );
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'LIMIT_REACHED', details: { limit: 'trips' } });
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  it('[NFR-010] another user pet (or a pet being deleted) is 404, nothing written', async () => {
    evaluate.evaluateTrip.mockResolvedValue({
      status: 'pet_unavailable',
      petId: REX,
      reason: 'not_owner',
    });
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(404);
    expect(world.txs).toHaveLength(0);
    evaluate.evaluateTrip.mockResolvedValue(okEvaluation());
    world.txErrors.push(
      canceled([
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'None' },
        { code: 'ConditionalCheckFailed' },
      ]),
    );
    expect((await call('/v1/travel-plans', { headers: idem(), body: BODY })).statusCode).toBe(404);
  });

  it('[FR-158] validation: an entry time the rules need is 400 on entryTime; 11 pets; a past entry; no key', async () => {
    evaluate.evaluateTrip.mockResolvedValue({
      status: 'invalid',
      field: 'entryTime',
      code: 'entry_time_required',
    });
    let res = await call('/v1/travel-plans', {
      headers: idem(),
      body: { ...BODY, entryTime: null },
    });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['body', 'entryTime'], code: 'entry_time_required' }] },
    });
    const many = Array.from(
      { length: 11 },
      (_v, i) => `01JDX5K8Q2N3V4W5X6Y7Z8A9B${String.fromCharCode(67 + i)}`,
    );
    res = await call('/v1/travel-plans', { headers: idem(), body: { ...BODY, petIds: many } });
    expect(res.statusCode).toBe(400);
    res = await call('/v1/travel-plans', {
      headers: idem(),
      body: { ...BODY, entryDate: '2026-12-01' },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(bodyOf(res))).toContain('date_in_past');
    res = await call('/v1/travel-plans', { headers: {}, body: BODY });
    expect(res.statusCode).toBe(400);
    expect(world.txs).toHaveLength(0);
  });

  it('[NFR-014] [CL-29] no log line holds the trip name, the pet name, the entry date or a rule text', async () => {
    world.pets.set(REX, { ...world.pets.get(REX)!, name: 'Rex-Secret-Name' });
    const logs = await captureLogs();
    expect(
      (
        await call('/v1/travel-plans', {
          headers: idem(),
          body: { ...BODY, name: 'Trip-Secret-Name' },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await call('/v1/travel-plans', {
          headers: idem('key-other-0123456789'),
          body: { ...BODY, name: 'Trip-Secret-Name', petIds: [] },
        })
      ).statusCode,
    ).toBe(400);
    expect(logs.text()).toContain('TravelPlanCreated');
    logs.expectClean('Trip-Secret-Name', 'Rex-Secret-Name', '2026-12-30');
  });

  it('[NFR-011] over the write limit: 429 with Retry-After, nothing written', async () => {
    world.rateCount = 61;
    const res = await call('/v1/travel-plans', { headers: idem(), body: BODY });
    expect(res.statusCode).toBe(429);
    expect(res.headers?.['retry-after']).toBeDefined();
    expect(world.txs).toHaveLength(0);
  });

  it('[NFR-010] a missing authorizer claim cannot reach the handler: 401', async () => {
    expect(NOW.getTime()).toBeGreaterThan(0);
    const { jwtEvent, lambdaContext, asStructured } =
      await import('../../platform/middleware/fixtures.test-helpers.ts');
    const { withPlatform } = await import('../../platform/middleware/index.ts');
    const { httpRouter } = await import('../../platform/router.ts');
    const h = withPlatform(
      httpRouter([{ method: 'POST', path: TRAVEL_PLANS_PATH, handler: create }]),
    );
    const res = asStructured(
      await h(
        jwtEvent({ method: 'POST', path: '/v1/travel-plans', claims: {}, body: '{}' }),
        lambdaContext(),
      ),
    );
    expect(res.statusCode).toBe(401);
  });
});
