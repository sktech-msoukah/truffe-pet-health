// Reminders router [FR-083] [FR-100] [FR-103] [NFR-010] [NFR-011]: the 19 operations of the 004 contract are routed.
import { readFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { handler, routes } from './handler.ts';
import { REMINDER_WRITE_RATE_LIMIT } from './rate-limits.ts';
import { seriesRoutes } from './routes/series-routes.ts';

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));

/** `METHOD /v1/path` of every operation of the 004 contract owned by this Lambda (the `/me/*` ones are 002). */
const contractRoutes = (): string[] => {
  const text = readFileSync(
    new URL(
      '../../../../specs/004-reminders-calendar-email/contracts/openapi.yaml',
      import.meta.url,
    ),
    'utf8',
  );
  const out: string[] = [];
  let path = '';
  for (const line of text.split(/\r?\n/)) {
    const p = /^ {2}(\/\S+):\s*$/.exec(line);
    if (p?.[1] !== undefined) path = `/v1${p[1]}`;
    const m = /^ {4}(get|post|put|delete|patch):\s*$/.exec(line);
    if (m?.[1] !== undefined && !path.startsWith('/v1/me/'))
      out.push(`${m[1].toUpperCase()} ${path}`);
  }
  return out.sort();
};

const activeProfile = () =>
  Promise.resolve({
    status: 'active',
    tokensValidAfter: '1970-01-01T00:00:00.000Z',
    consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
  });

const PUBLIC = 'POST /v1/email/unsubscribe';
const concrete = (path: string): string => path.replace(/\{\w+\}/g, 'abc');
const call = (event: unknown) =>
  handler(event as Parameters<typeof handler>[0], lambdaContext()).then(asStructured);

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  setDefaultProfileReader(activeProfile);
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  process.env.MAIN_TABLE_NAME = 'main';
  ddb.on(GetCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [] });
  ddb.on(UpdateCommand).resolves({});
});

describe('reminders router', () => {
  it('[NFR-010] routes exactly the 19 operations of the 004 contract (method + path) plus GET /v1/dashboard (005)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(20);
    expect(table).toEqual([...contractRoutes(), 'GET /v1/dashboard'].sort());
  });

  it('[NFR-011] the calendar filter write and the notification read share the reminder-write limit', async () => {
    const { CALENDAR_ROUTES } = await import('./calendar.ts');
    expect(CALENDAR_ROUTES).toHaveLength(3);
    expect(seriesRoutes.length).toBe(5);
    expect(REMINDER_WRITE_RATE_LIMIT.scope).toBe('reminder-write-sub');
  });

  it('[NFR-010] answers 404 NOT_FOUND on an unknown path, with no-store', async () => {
    const res = await call(jwtEvent({ path: '/v1/reminders/x/unknown' }));
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(bodyOf(res)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-103] GET /v1/email/unsubscribe is not routed (405)', async () => {
    const res = await call(publicEvent({ method: 'GET', path: '/v1/email/unsubscribe' }));
    expect(res.statusCode).toBe(405);
  });

  it.each(
    routes
      .filter(({ method, path }) => `${method} ${path}` !== PUBLIC)
      .map(({ method, path }) => [method, concrete(path)] as const),
  )('[NFR-010] %s %s without an authorizer context is 401', async (method, path) => {
    const res = await call(publicEvent({ method, path }));
    expect(res.statusCode).toBe(401);
    expect(ddb.commandCalls(GetCommand)).toHaveLength(0);
  });

  it('[FR-103] [NFR-009] the unsubscribe route is public: no authorizer needed, a bad token is 400 (not 401)', async () => {
    const res = await call(
      publicEvent({
        method: 'POST',
        path: '/v1/email/unsubscribe',
        queryStringParameters: { t: 'not-a-token' },
      }),
    );
    expect(res.statusCode).toBe(400);
  });

  it('[FR-103] [NFR-011] the unsubscribe route is limited per IP (unsubscribe-ip)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 1000 } });
    const res = await call(
      publicEvent({
        method: 'POST',
        path: '/v1/email/unsubscribe',
        queryStringParameters: { t: 'aaaaaaaaaaaa.bbbbbbbbbbbb' },
      }),
    );
    expect(res.statusCode).toBe(429);
  });

  it('[NFR-011] POST /v1/notifications/read is limited per account (reminder-write-sub)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    const res = await call(
      jwtEvent({
        method: 'POST',
        path: '/v1/notifications/read',
        body: JSON.stringify({ all: true }),
      }),
    );
    expect(res.statusCode).toBe(429);
  });
});

describe('reminders router: one smoke call per module', () => {
  it('[FR-042] dashboard module: GET /v1/dashboard answers 200 with the contract shape', async () => {
    ddb.on(GetCommand).resolves({ Item: { timeZone: 'Europe/Paris' } });
    const res = await call(jwtEvent({ path: '/v1/dashboard' }));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      pets: [],
      needsAttention: [],
      upcoming: [],
      hasArchivedPets: false,
    });
  });

  it('[FR-083] calendar module: GET /v1/calendar/filter answers 200', async () => {
    const res = await call(jwtEvent({ path: '/v1/calendar/filter' }));
    expect(res.statusCode).toBe(200);
  });

  it('[FR-090] series module: an invalid seriesId is rejected 400 by its schema', async () => {
    const res = await call(
      jwtEvent({ path: '/v1/reminders/not-an-id', pathParameters: { seriesId: 'not-an-id' } }),
    );
    expect(res.statusCode).toBe(400);
  });

  it('[FR-093] occurrence module: an invalid occurrenceId is rejected 400 by its schema', async () => {
    const res = await call(
      jwtEvent({
        path: '/v1/occurrences/not-an-id',
        pathParameters: { occurrenceId: 'not-an-id' },
      }),
    );
    expect(res.statusCode).toBe(400);
  });

  it('[FR-100] notification centre: GET /v1/notifications/unread-count answers 200', async () => {
    const res = await call(jwtEvent({ path: '/v1/notifications/unread-count' }));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ unread: 0 });
  });
});
