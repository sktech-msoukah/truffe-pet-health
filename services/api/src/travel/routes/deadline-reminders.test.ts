// Tests of `POST /v1/travel-plans/{tripId}/deadline-reminders` (010 CL-21) [US-056] [FR-171] [NFR-010] [NFR-011]
// [NFR-034]. The 004 `createSeries` is stubbed; the table is a small fake behind the mocked DocumentClient.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../../platform/ddb.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../../platform/middleware/session-guard.ts';
import { httpRouter } from '../../platform/router.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { TRAVEL_DEADLINE_REMINDERS_PATH } from '../paths.ts';
import { deadlineSeriesId } from '../reminders.ts';

const series = vi.hoisted(() => ({
  createSeries: vi.fn(),
  cancelSeries: vi.fn(),
  getSeriesItem: vi.fn(),
}));
vi.mock('../../reminders/series.ts', () => series);

import route, { setDeadlineRemindersClock } from './deadline-reminders.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1M2';
const REX = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
const NOW = new Date('2026-12-10T10:00:00Z');
const KEY = 'key-0123456789abcdef';

const handler = withPlatform(
  httpRouter([{ method: 'POST', path: TRAVEL_DEADLINE_REMINDERS_PATH, handler: route }]),
);

interface Fake {
  trip: Record<string, unknown> | undefined;
  result: Record<string, unknown> | undefined;
  petOwner: string;
  activeSeries: Set<string>;
}
let fake: Fake;

const RESULT = {
  evaluatedAt: '2026-12-09T08:00:00.000Z',
  trigger: 'view',
  resultHash: 'h',
  engineVersion: '1.1.0',
  rules: null,
  overall: 'action_needed',
  reason: null,
  entry: null,
  tripItems: [],
  nationalNoteIds: [],
  pets: [
    {
      petId: REX,
      overall: 'action_needed',
      items: [
        {
          item: 'echinococcus',
          deadlines: [
            { kind: 'window_start', at: '2026-12-15T10:00:00Z' },
            { kind: 'window_end', at: '2026-12-19T10:00:00Z' },
            { kind: 'vaccinate_by', date: '2026-12-25' },
          ],
        },
      ],
    },
  ],
};

beforeEach(() => {
  ddb.reset();
  vi.resetAllMocks();
  resetDocClient();
  clearSessionCache();
  setDeadlineRemindersClock(() => NOW);
  process.env.MAIN_TABLE_NAME = 'main';
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  fake = {
    trip: {
      PK: `USER#${SUB}`,
      SK: `TRIP#${TRIP}`,
      ownerId: SUB,
      tripId: TRIP,
      destination: 'IE',
      petIds: [REX],
      entryDate: '2026-12-20',
    },
    result: RESULT,
    petOwner: SUB,
    activeSeries: new Set(),
  };
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => {
    if (input.Key.SK === 'PROFILE') return { Item: { timeZone: 'Europe/Paris', language: 'en' } };
    if (input.Key.SK === `TRIP#${TRIP}`) return { Item: fake.trip };
    return {};
  });
  ddb.on(QueryCommand).callsFake(() => ({ Items: fake.result === undefined ? [] : [fake.result] }));
  ddb
    .on(BatchGetCommand)
    .callsFake(
      (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => {
        const [table, req] = Object.entries(input.RequestItems)[0]!;
        const found = req.Keys.flatMap((k): Record<string, unknown>[] => {
          if (k.SK === 'META') {
            return [
              { ...k, ownerId: fake.petOwner, status: 'active', name: 'Rex', species: 'dog' },
            ];
          }
          if (k.SK === 'IDENT') return [];
          return fake.activeSeries.has(k.SK.replace('RSER#', ''))
            ? [{ ...k, ownerId: SUB, state: 'active' }]
            : [];
        });
        return { Responses: { [table]: found } };
      },
    );
  series.createSeries.mockImplementation((i: { idempotencyKey: string; body: { petId: string } }) =>
    Promise.resolve({
      seriesId: idFromKey(SUB, 'reminder', i.idempotencyKey),
      replay: false,
      series: { state: 'active' },
    }),
  );
});
afterEach(() => expectAllCommandsSafe(ddb));

const call = (
  body: unknown,
  opts: { headers?: Record<string, string>; tripId?: string; claims?: Record<string, string> } = {},
) =>
  handler(
    jwtEvent({
      method: 'POST',
      path: `/v1/travel-plans/${opts.tripId ?? TRIP}/deadline-reminders`,
      headers: opts.headers ?? { 'idempotency-key': KEY },
      pathParameters: { tripId: opts.tripId ?? TRIP },
      body: JSON.stringify(body),
    }),
    lambdaContext(),
  ).then(asStructured);

interface Body {
  created: { proposalId: string }[];
  existing: { proposalId: string }[];
  proposals: { proposalId: string; kind: string; created: boolean }[];
  details?: { reason: string; proposals: { proposalId: string }[] };
}
const proposalsNow = async (): Promise<Body['proposals']> => {
  const res = await call({ proposalIds: ['0000000000000000'] });
  return (bodyOf(res) as Body).details!.proposals as Body['proposals'];
};

describe('POST /v1/travel-plans/{tripId}/deadline-reminders', () => {
  it('[FR-171] [US-056] one confirmed id creates exactly that reminder', async () => {
    const all = await proposalsNow();
    expect(all.map((p) => p.kind)).toEqual([
      'ech_window_opens',
      'ech_window_closes_soon',
      'vaccinate_by',
    ]);
    const res = await call({ proposalIds: [all[0]!.proposalId] });
    expect(res.statusCode).toBe(200);
    const body = bodyOf(res) as Body;
    expect(body.created.map((r) => r.proposalId)).toEqual([all[0]!.proposalId]);
    expect(body.existing).toEqual([]);
    expect(body.proposals.map((p) => p.created)).toEqual([true, false, false]);
    expect(series.createSeries).toHaveBeenCalledTimes(1);
    expect(series.createSeries.mock.calls[0]![0]).toMatchObject({
      sub: SUB,
      kind: 'trip_deadline',
      sourceTripId: TRIP,
    });
  });

  it('[FR-171] [NFR-034] "all" after one: the first is not duplicated; a second "all" creates nothing', async () => {
    const all = await proposalsNow();
    fake.activeSeries.add(deadlineSeriesId(SUB, TRIP, all[0]!.proposalId));
    const res = await call({ proposalIds: all.map((p) => p.proposalId) });
    const body = bodyOf(res) as Body;
    expect(body.created).toHaveLength(2);
    expect(body.existing.map((r) => r.proposalId)).toEqual([all[0]!.proposalId]);
    expect(series.createSeries).toHaveBeenCalledTimes(2);

    for (const p of all) fake.activeSeries.add(deadlineSeriesId(SUB, TRIP, p.proposalId));
    series.createSeries.mockClear();
    const again = bodyOf(await call({ proposalIds: all.map((p) => p.proposalId) })) as Body;
    expect(again.created).toEqual([]);
    expect(again.existing).toHaveLength(3);
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  it('[FR-171] an outdated or unknown proposal id gives 409 proposal_outdated with the current proposals, nothing created', async () => {
    const res = await call({ proposalIds: ['0000000000000000'] });
    expect(res.statusCode).toBe(409);
    const body = bodyOf(res) as {
      code: string;
      details: { reason: string; proposals: unknown[] };
    };
    expect(body.code).toBe('RESOURCE_READ_ONLY');
    expect(body.details.reason).toBe('proposal_outdated');
    expect(body.details.proposals).toHaveLength(3);
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  it('[FR-171] no stored result: no proposals, so any id is outdated', async () => {
    fake.result = undefined;
    const res = await call({ proposalIds: ['0000000000000000'] });
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as Body).details!.proposals).toEqual([]);
  });

  it('[NFR-010] [CL-27] another user trip, a missing trip and a foreign pet are 404', async () => {
    fake.trip = undefined;
    expect((await call({ proposalIds: ['0000000000000000'] })).statusCode).toBe(404);
    fake.trip = { ownerId: 'someone-else', tripId: TRIP, petIds: [REX], destination: 'IE' };
    expect((await call({ proposalIds: ['0000000000000000'] })).statusCode).toBe(404);
    fake.trip = { ownerId: SUB, tripId: TRIP, petIds: [REX], destination: 'IE' };
    fake.petOwner = 'someone-else';
    expect((await call({ proposalIds: ['0000000000000000'] })).statusCode).toBe(404);
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  it('[FR-171] validation: body, ids, duplicates, path and Idempotency-Key give 400', async () => {
    expect((await call({ proposalIds: [] })).statusCode).toBe(400);
    expect((await call({ proposalIds: ['bad'] })).statusCode).toBe(400);
    expect((await call({ proposalIds: ['0000000000000000', '0000000000000000'] })).statusCode).toBe(
      400,
    );
    expect((await call({ proposalIds: ['0000000000000000'], extra: 1 })).statusCode).toBe(400);
    expect((await call({ proposalIds: ['0000000000000000'] }, { tripId: 'nope' })).statusCode).toBe(
      400,
    );
    const res = await call({ proposalIds: ['0000000000000000'] }, { headers: {} });
    expect(res.statusCode).toBe(400);
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  it('[NFR-011] [CL-25] over the write limit: 429 with Retry-After, nothing created', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 61 } });
    const res = await call({ proposalIds: ['0000000000000000'] });
    expect(res.statusCode).toBe(429);
    expect(res.headers?.['retry-after']).toBeDefined();
    expect(series.createSeries).not.toHaveBeenCalled();
  });

  it('[NFR-011] the write rate limit (travel-write-sub) is consumed', async () => {
    await call({ proposalIds: ['0000000000000000'] });
    const keys = ddb.commandCalls(UpdateCommand).map((c) => JSON.stringify(c.args[0].input.Key));
    expect(keys.some((k) => k.includes('travel-write-sub'))).toBe(true);
  });
});
