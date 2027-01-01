// Tests of GET /v1/admin/metrics [US-070] [FR-206] [NFR-021] (spec 011 CL-13 to CL-18, data-model §3.1).
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { MetricsResponseSchema } from '@truffe-pet-health/shared/api/metrics';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOVA_LITE, testEnv } from '../ai-config/fixtures.test-helpers.ts';
import { resetAiConfigCache } from '../ai-config/read.ts';
import { captureLogs } from '../platform/middleware/log-capture.test-helpers.ts';
import { accessClaims, jwtEvent } from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  asStructured,
  bodyOf,
  freshWorld,
  installWorld,
  lambdaContext,
  type World,
} from './fixtures.test-helpers.ts';
import { getAdminMetrics, resolveMonth, shiftMonth } from './metrics.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const cognito = mockClient(CognitoIdentityProviderClient);
const handler = withPlatform(getAdminMetrics);
let world: World;
let partitions: Record<string, Record<string, number>>;

const ENV_KEYS = [
  'APP_ENV',
  'AI_ALLOWED_MODELS',
  'AI_DEFAULTS',
  'MESSAGING_FROM_EMAIL_PARAM',
  'METRICS_AGGREGATOR_ENABLED',
] as const;

const call = async (options: { query?: Record<string, string>; groups?: string } = {}) => {
  world.callerGroups = (options.groups ?? '[support]')
    .slice(1, -1)
    .split(',')
    .filter((g) => g !== '');
  const res = asStructured(
    await handler(
      jwtEvent({
        method: 'GET',
        path: '/v1/admin/metrics',
        claims: accessClaims({ 'cognito:groups': options.groups ?? '[support]' }),
        ...(options.query !== undefined && { queryStringParameters: options.query }),
      }),
      lambdaContext(),
    ),
  );
  return {
    status: res.statusCode,
    headers: res.headers,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads nested response fields freely
    body: bodyOf(res) as Record<string, any>,
    raw: res.body ?? '',
  };
};

beforeEach(() => {
  ddb.reset();
  cognito.reset();
  world = freshWorld();
  installWorld(ddb, cognito, world);
  Object.assign(process.env, testEnv({ MESSAGING_FROM_EMAIL_PARAM: '/truffe/from' }));
  resetAiConfigCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-02-20T10:00:00.000Z'));
  partitions = {};
  ddb.on(QueryCommand).callsFake((input: { ExpressionAttributeValues: { ':pk': string } }) => ({
    Items: Object.entries(partitions[input.ExpressionAttributeValues[':pk']] ?? {}).map(
      ([SK, value]) => ({ SK, value }),
    ),
  }));
});

afterEach(() => {
  vi.useRealTimers();
  for (const key of ENV_KEYS) delete process.env[key];
  expectAllCommandsSafe(ddb);
});

const collected = () => {
  world.items.COLLECTION = { collectedFrom: '2027-01-10T10:02:11Z' };
};

describe('GET /v1/admin/metrics', () => {
  it('[FR-206] [US-070] computes counters, rates, percentiles and goals G1 to G8, parsed by MetricsResponseSchema', async () => {
    collected();
    world.items.TOTAL = { spentMicroUsd: 50_000 };
    partitions['METRICS#2027-02'] = {
      '_placeholder#_': 0,
      'signups#_': 20,
      'verified#_': 20,
      'mau#_': 20,
      'petsCreated#dog': 5,
      'importsReady#_': 9,
      'importsFailed#_': 1,
      'importsSubmitted#_': 10,
      'importsConfirmed#_': 8,
      'importSeconds#le30': 6,
      'importSeconds#le90': 3,
      'importSeconds#gt600': 1,
      'fieldsFound#_': 100,
      'fieldsEdited#_': 10,
      'emailsSent#_': 100,
      'emailSuppressed#bounce': 1,
      'g1Activated#2027-02': 15,
      'g2Users#_': 10,
      'g6Retained#2027-02': 7,
      'g7Unconfirmed#_': 0,
      'travelChecks#quick': 3,
      'travelChecks#trip': 2,
    };
    partitions['METRICS#2027-01'] = { 'travelChecks#quick': 1 };
    partitions['METRICS#ALL'] = { 'verifiedUsers#_': 40, 'usersWithTrip#_': 10, 'pets#dog': 30 };
    const r = await call();
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const body = MetricsResponseSchema.parse(r.body);
    expect(body).toMatchObject({
      month: '2027-02',
      previousMonth: '2027-01',
      collectedFrom: '2027-01-10T10:02:11Z',
      collection: 'enabled',
      aiSpend: { month: '2027-02', spentUsd: 0.05, capUsd: 0.2, ratio: 0.25 },
    });
    expect(body.benchmark).toMatchObject({ modelId: NOVA_LITE, synthetic: true });
    expect(body.current.imports.successRate).toMatchObject({
      numerator: 9,
      denominator: 10,
      value: 0.9,
    });
    expect(body.current.imports.medianSeconds).toEqual({ upperBoundSeconds: 30 });
    expect(body.current.imports.p95Seconds).toEqual({ upperBoundSeconds: null, overMax: true });
    expect(body.current.fieldEditRate.value).toBe(0.1);
    expect(body.current.travelChecks.total.value).toBe(5);
    expect(body.current.petsCreated.cat.value).toBe(0);
    expect(body.stock.pets.dog.value).toBe(30);
    const goal = (id: string) => body.goals.find((g) => g.id === id)!;
    expect(body.goals.map((g) => g.id)).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8']);
    expect(goal('G1')).toMatchObject({ status: 'met', ratio: { value: 0.75 } });
    expect(goal('G2')).toMatchObject({ status: 'met', ratio: { value: 0.5 } });
    expect(goal('G3')).toMatchObject({ status: 'met', ratio: { value: 0.9 } });
    expect(goal('G4')).toMatchObject({
      status: 'not_enough_data',
      ratio: { reason: 'window_not_complete' },
    });
    expect(goal('G5')).toMatchObject({
      status: 'met',
      ratio: { value: 0.25 },
      trend: { current: 5, previous: 1 },
    });
    expect(goal('G6')).toMatchObject({
      status: 'not_enough_data',
      ratio: { reason: 'window_not_complete' },
    });
    expect(goal('G7')).toMatchObject({ status: 'met', count: { value: 0 }, structural: 0 });
    expect(goal('G8')).toMatchObject({ status: 'met', ratio: { value: 0.99 } });
  });

  it('[FR-206] G4 and G6 are judged once their windows have passed, G5 not_met below target', async () => {
    collected();
    vi.setSystemTime(new Date('2027-04-10T10:00:00.000Z'));
    partitions['METRICS#2027-02'] = {
      'g4Due#2027-02': 20,
      'g4Resolved7#2027-02': 10,
      'verified#_': 10,
      'g6Retained#2027-02': 5,
    };
    partitions['METRICS#ALL'] = { 'verifiedUsers#_': 50, 'usersWithTrip#_': 5 };
    const r = await call({ query: { month: '2027-02' } });
    const goals = MetricsResponseSchema.parse(r.body).goals;
    expect(goals.find((g) => g.id === 'G4')).toMatchObject({
      status: 'not_met',
      ratio: { value: 0.5 },
    });
    expect(goals.find((g) => g.id === 'G6')).toMatchObject({
      status: 'met',
      ratio: { value: 0.5 },
    });
    expect(goals.find((g) => g.id === 'G5')).toMatchObject({ status: 'not_met' });
  });

  it('[FR-206] a denominator below 10 is not_enough_data', async () => {
    collected();
    partitions['METRICS#2027-02'] = { 'verified#_': 4, 'g1Activated#2027-02': 4 };
    const r = await call();
    expect(MetricsResponseSchema.parse(r.body).goals[0]).toMatchObject({
      id: 'G1',
      status: 'not_enough_data',
    });
  });

  it('[FR-206] months before collectedFrom answer null with reason not_collected', async () => {
    collected();
    const r = await call({ query: { month: '2026-12' } });
    const body = MetricsResponseSchema.parse(r.body);
    expect(body.current.signups).toEqual({ value: null, reason: 'not_collected' });
    expect(body.previous.signups).toEqual({ value: null, reason: 'not_collected' });
    expect(body.current.imports.successRate).toMatchObject({
      value: null,
      reason: 'not_collected',
    });
    expect(body.stock.verifiedUsers.value).toBe(0);
    expect(body.goals.every((g) => g.status === 'not_enough_data' || g.id === 'G5')).toBe(true);
  });

  it('[FR-206] before any collection: not_collected, or collection_disabled when the aggregator is off', async () => {
    const enabled = MetricsResponseSchema.parse((await call()).body);
    expect(enabled.collectedFrom).toBeNull();
    expect(enabled.stock.since).toBeNull();
    expect(enabled.stock.verifiedUsers).toEqual({ value: null, reason: 'not_collected' });
    process.env.METRICS_AGGREGATOR_ENABLED = 'false';
    const off = MetricsResponseSchema.parse((await call()).body);
    expect(off.collection).toBe('disabled');
    expect(off.current.signups).toEqual({ value: null, reason: 'collection_disabled' });
  });

  it('[FR-206] email metrics and G8 answer email_disabled while email is disabled', async () => {
    collected();
    delete process.env.MESSAGING_FROM_EMAIL_PARAM;
    partitions['METRICS#2027-02'] = { 'emailsSent#_': 100, 'remindersSent#inapp': 7 };
    const body = MetricsResponseSchema.parse((await call()).body);
    expect(body.current.remindersSent.inapp).toMatchObject({ value: 7 });
    expect(body.current.email.sent).toEqual({ value: null, reason: 'email_disabled' });
    expect(body.current.email.bounceRate).toMatchObject({ value: null, reason: 'email_disabled' });
    expect(body.current.remindersSent.email).toEqual({ value: null, reason: 'email_disabled' });
    expect(body.goals.find((g) => g.id === 'G8')).toMatchObject({
      status: 'not_enough_data',
      ratio: { reason: 'email_disabled' },
    });
  });

  it('[NFR-021] the JSON holds no "@" and no fixture name', async () => {
    collected();
    partitions['METRICS#2027-02'] = { 'signups#_': 3 };
    const r = await call();
    expect(r.raw).not.toContain('@');
    expect(r.raw).not.toMatch(/claire|example\.org|Rex|Milo/i);
  });

  it('[FR-206] logs MetricsViewed with the role and nothing else', async () => {
    const logs = captureLogs();
    await call({ groups: '[rules-editor]' });
    const entry = logs.lines().find((e) => e.event === 'MetricsViewed');
    expect(entry).toMatchObject({ role: 'rules-editor' });
    expect(Object.keys(entry ?? {}).some((k) => k === 'sub' || k === 'email')).toBe(false);
    logs.restore();
  });

  it.each(['[support]', '[rules-editor]', '[admin]'])(
    '[US-070] role %s can read',
    async (groups) => {
      expect((await call({ groups })).status).toBe(200);
    },
  );

  it('[FR-206] a caller without a staff role gets 404', async () => {
    expect((await call({ groups: '[]' })).status).toBe(404);
  });

  it('[FR-206] reads no more than 3 queries and 0 writes of the data', async () => {
    collected();
    await call();
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(3);
  });

  it.each(['2027-13', 'abc', '2025-01', '2027-03'])('[FR-206] month %s is a 400', async (month) => {
    const r = await call({ query: { month } });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('VALIDATION_FAILED');
  });

  it('[FR-206] accepts the oldest month (12 back) and rejects unknown parameters', async () => {
    expect((await call({ query: { month: '2026-02' } })).status).toBe(200);
    expect((await call({ query: { foo: 'x' } })).status).toBe(400);
  });
});

describe('month helpers', () => {
  it('shifts months across years and bounds the range', () => {
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(resolveMonth({}, new Date('2027-02-20T00:00:00Z'))).toBe('2027-02');
    expect(() => resolveMonth({ month: '2026-01' }, new Date('2027-02-20T00:00:00Z'))).toThrow();
  });
});
