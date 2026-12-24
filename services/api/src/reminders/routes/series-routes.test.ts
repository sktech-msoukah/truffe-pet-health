// Tests of the reminder series routes [US-033] [US-035] [FR-090] [FR-091] [FR-097] [NFR-010] [NFR-011] (T015).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  TransactWriteCommand,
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
import {
  FAILED,
  NOW,
  OK,
  OTHER_SUB,
  PET,
  SERIES,
  SUB,
  cancelled,
  installDb,
  makeOcc,
  makeSeries,
  newDb,
  seed,
  wire,
  type Db,
} from '../test-helpers.ts';
import { seriesRoutes } from './series-routes.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
});

const handler = withPlatform(httpRouter(seriesRoutes));
const KEY = 'key-0123456789abcdef';
let db: Db;

const call = (
  method: string,
  path: string,
  opts: {
    body?: unknown;
    headers?: Record<string, string>;
    query?: Record<string, string>;
    params?: Record<string, string>;
    claims?: Record<string, string>;
  } = {},
) =>
  handler(
    jwtEvent({
      method,
      path,
      headers: opts.headers ?? {},
      ...(opts.params !== undefined && { pathParameters: opts.params }),
      ...(opts.query !== undefined && { queryStringParameters: opts.query }),
      ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    }),
    lambdaContext(),
  ).then(asStructured);

const createBody = (over: Record<string, unknown> = {}) => ({
  petId: PET,
  title: 'Vermifuge',
  category: 'antiparasitic',
  dueDate: '2026-12-31',
  recurrence: { type: 'every', every: 3, unit: 'month', ends: { type: 'never' } },
  repeatFrom: 'completion',
  leadDays: [7, 0],
  channels: ['inapp', 'email'],
  ...over,
});
const post = (
  body: unknown = createBody(),
  headers: Record<string, string> = { 'idempotency-key': KEY },
) => call('POST', '/v1/reminders', { body, headers });
const one = `/v1/reminders/${SERIES}`;
const params = { seriesId: SERIES };
const ifMatch = (v: number) => ({ 'if-match': `"v${v}"` });
const issuesOf = (res: unknown) =>
  (bodyOf(res) as { details: { issues: { path: string[]; code: string }[] } }).details.issues;

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  clearSessionCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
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
  db = newDb();
  installDb(ddb, db);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

const rateScopes = () =>
  ddb.commandCalls(UpdateCommand).map((c) => String((c.args[0].input.Key as { PK: string }).PK));

describe('POST /v1/reminders', () => {
  it('[FR-090] [US-033] creates the series: 201, ETag "v1", Location, detail body', async () => {
    const res = await post();
    expect(res.statusCode).toBe(201);
    const id = idFromKey(SUB, 'reminder', KEY);
    expect(res.headers.etag).toBe('"v1"');
    expect(res.headers.location).toBe(`/v1/reminders/${id}`);
    expect(res.headers['content-type']).toBe('application/json');
    expect(bodyOf(res)).toMatchObject({
      series: { seriesId: id, petId: PET, state: 'active', recurring: true, version: 1 },
      current: { seq: 1, dueDate: '2026-12-31' },
      history: [],
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[NFR-034] a retried create answers 200 with Idempotent-Replay', async () => {
    const id = idFromKey(SUB, 'reminder', KEY);
    seed(
      db,
      makeSeries({ SK: `RSER#${id}` }),
      makeOcc(1, { seriesId: id, SK: `OCC#${id}#000001` }),
    );
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([OK, { ...FAILED, Item: wire({ ownerId: SUB }) }, OK]));
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.headers['idempotent-replay']).toBe('true');
    expect(res.headers.etag).toBe('"v1"');
    expect((bodyOf(res) as { series: { seriesId: string } }).series.seriesId).toBe(id);
  });

  it('[FR-090] a missing Idempotency-Key gives 400 on the header', async () => {
    const res = await post(createBody(), {});
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({ path: ['header', 'Idempotency-Key'], code: 'required' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-090] a malformed Idempotency-Key gives 400 invalid_format', async () => {
    const res = await post(createBody(), { 'idempotency-key': 'short' });
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({
      path: ['header', 'Idempotency-Key'],
      code: 'invalid_format',
    });
  });

  it('[FR-091] an invalid body gives 400 VALIDATION_FAILED without writing', async () => {
    const res = await post(createBody({ title: '', category: 'nope' }));
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-090] a due date out of the window gives 400 out_of_range', async () => {
    const res = await post(createBody({ dueDate: '2040-01-01' }));
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({ path: ['body', 'dueDate'], code: 'out_of_range' });
  });

  it('[NFR-010] a pet of another owner gives 404', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    expect((await post()).statusCode).toBe(404);
  });

  it('[FR-054] an archived pet gives 409 RESOURCE_READ_ONLY pet_not_active', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
  });

  it('[NFR-011] applies reminder-write-sub and answers 429 over the limit', async () => {
    await post();
    expect(rateScopes().some((k) => k.includes('reminder-write-sub'))).toBe(true);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 301 } });
    const res = await post();
    expect(res.statusCode).toBe(429);
  });

  it('[NFR-009] a missing token gives 401', async () => {
    const res = asStructured(
      await handler(
        jwtEvent({ method: 'POST', path: '/v1/reminders', claims: {} }),
        lambdaContext(),
      ),
    );
    expect(res.statusCode).toBe(401);
  });
});

describe('GET /v1/reminders', () => {
  it('[US-033] lists the active series by default', async () => {
    seed(db, makeSeries(), makeOcc(1));
    seed(db, makeSeries({ SK: 'RSER#OTHER', state: 'cancelled' }));
    const res = await call('GET', '/v1/reminders');
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as { items: { seriesId: string }[] }).items.map((i) => i.seriesId)).toEqual(
      [SERIES],
    );
    expect(rateScopes()).toHaveLength(0);
  });

  it('[US-033] filters by pet and state', async () => {
    seed(db, makeSeries({ state: 'cancelled' }));
    const res = await call('GET', '/v1/reminders', { query: { petId: PET, state: 'cancelled' } });
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('[FR-091] an unknown state gives 400', async () => {
    expect((await call('GET', '/v1/reminders', { query: { state: 'bogus' } })).statusCode).toBe(
      400,
    );
  });

  it('[NFR-010] the pet of another owner gives 404', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    expect((await call('GET', '/v1/reminders', { query: { petId: PET } })).statusCode).toBe(404);
  });
});

describe('GET /v1/reminders/{seriesId}', () => {
  it('[US-033] returns the series with the current occurrence, the history and the ETag', async () => {
    seed(
      db,
      makeSeries({ version: 3, currentSeq: 2 }),
      makeOcc(2, { dueDate: '2026-12-30' }),
      makeOcc(1, { state: 'done', dueDate: '2026-12-01', completedOn: '2026-12-01' }),
    );
    const res = await call('GET', one, { params });
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v3"');
    const out = bodyOf(res) as { current: { seq: number }; history: { seq: number }[] };
    expect(out.current.seq).toBe(2);
    expect(out.history.map((h) => h.seq)).toEqual([1]);
  });

  it('[NFR-010] a missing series and a series of another owner give 404', async () => {
    expect((await call('GET', one, { params })).statusCode).toBe(404);
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    expect((await call('GET', one, { params })).statusCode).toBe(404);
  });

  it('[FR-091] a malformed series id gives 400', async () => {
    const res = await call('GET', '/v1/reminders/bad', { params: { seriesId: 'bad' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /v1/reminders/{seriesId}/cancel', () => {
  const cancel = (headers: Record<string, string> = ifMatch(1)) =>
    call('POST', `${one}/cancel`, { params, headers });

  it('[FR-097] [US-035] cancels the series: 200, new ETag, state cancelled', async () => {
    seed(db, makeSeries(), makeOcc(1));
    // The in-memory table does not apply writes: the series update is applied by hand.
    ddb.on(UpdateCommand).callsFake((input: { Key: { SK: string } }) => {
      if (input.Key.SK === `RSER#${SERIES}`) {
        db.series[SERIES] = { ...db.series[SERIES]!, state: 'cancelled', version: 2 };
      }
      return { Attributes: { count: 1 } };
    });
    const res = await cancel();
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({ series: { state: 'cancelled', version: 2 } });
    expect(rateScopes().some((k) => k.includes('reminder-write-sub'))).toBe(true);
  });

  it('[FR-097] cancelling an already cancelled series answers 200 again', async () => {
    seed(db, makeSeries({ state: 'cancelled', version: 2 }), makeOcc(1, { state: 'cancelled' }));
    const res = await cancel(ifMatch(2));
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ series: { state: 'cancelled' } });
  });

  it('[NFR-034] a missing If-Match gives 400 and a malformed one gives 400', async () => {
    seed(db, makeSeries(), makeOcc(1));
    const missing = await cancel({});
    expect(missing.statusCode).toBe(400);
    expect(issuesOf(missing)).toContainEqual({ path: ['header', 'If-Match'], code: 'required' });
    const bad = await cancel({ 'if-match': 'abc' });
    expect(issuesOf(bad)).toContainEqual({ path: ['header', 'If-Match'], code: 'invalid_format' });
  });

  it('[NFR-034] a stale If-Match gives 409 VERSION_CONFLICT with the current series', async () => {
    seed(db, makeSeries({ version: 4 }), makeOcc(1));
    const res = await cancel(ifMatch(2));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { seriesId: SERIES, version: 4 } },
    });
  });

  it('[NFR-010] another owner gets 404, and 429 applies over the limit', async () => {
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    expect((await cancel()).statusCode).toBe(404);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 301 } });
    expect((await cancel()).statusCode).toBe(429);
  });
});

describe('DELETE /v1/reminders/{seriesId}', () => {
  const del = (headers: Record<string, string> = ifMatch(1)) =>
    call('DELETE', one, { params, headers });

  it('[FR-097] [US-035] deletes the series: 204 and the RSER item is deleted last', async () => {
    seed(db, makeSeries(), makeOcc(1));
    const res = await del();
    expect(res.statusCode).toBe(204);
    expect(res.body).toBeUndefined();
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toMatchObject({
      SK: `RSER#${SERIES}`,
    });
    expect(rateScopes().some((k) => k.includes('reminder-write-sub'))).toBe(true);
  });

  it('[FR-097] a very large series answers 202 deleting and keeps the series item', async () => {
    seed(db, makeSeries());
    for (let seq = 1; seq <= 1001; seq += 1) seed(db, makeSeries(), makeOcc(seq));
    const res = await del();
    expect(res.statusCode).toBe(202);
    expect(bodyOf(res)).toEqual({ status: 'deleting' });
    expect(ddb.commandCalls(BatchWriteCommand).length).toBeGreaterThan(0);
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a missing If-Match gives 400 and a stale one gives 409', async () => {
    seed(db, makeSeries({ version: 3 }), makeOcc(1));
    expect((await del({})).statusCode).toBe(400);
    const res = await del(ifMatch(1));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(ddb.commandCalls(DeleteCommand)).toHaveLength(0);
  });

  it('[NFR-010] a missing or foreign series gives 404; 429 over the limit', async () => {
    expect((await del()).statusCode).toBe(404);
    seed(db, makeSeries({ ownerId: OTHER_SUB }));
    expect((await del()).statusCode).toBe(404);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 301 } });
    expect((await del()).statusCode).toBe(429);
  });
});
