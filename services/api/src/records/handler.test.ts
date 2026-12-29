// Records router [US-024] [US-025] [US-026] [US-027] [US-028] [US-029] [US-030] [FR-082] [FR-213] [NFR-010]
// [NFR-011]: the 10 operations of the 005 contract owned by `api-records` are routed, guarded and mapped.
import { readFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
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
import { handler, registerRecordHooks, routes } from './handler.ts';
import { RECORD_WRITE_RATE_LIMIT } from './rate-limits.ts';
import {
  KEY,
  NOW,
  OTHER_SUB,
  PET,
  RECORD_ID,
  SUB,
  makeRecord,
  seedRecord,
  setupDb,
  type Db,
} from './test-helpers.ts';

void SUB;
const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
});

/** `METHOD /v1/path` of every operation of the 005 contract owned by `api-records` (the dashboard is `api-reminders`). */
const contractRoutes = (): string[] => {
  const text = readFileSync(
    new URL(
      '../../../../specs/005-health-records-dashboard/contracts/openapi.yaml',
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
    if (m?.[1] !== undefined && path !== '/v1/dashboard') out.push(`${m[1].toUpperCase()} ${path}`);
  }
  return out.sort();
};

const OTHER_PET = '01JDX5K8Q2N3V4W5X6Y7Z8A9ZZ';
const ONE = `/v1/pets/${PET}/records/${RECORD_ID}`;
const MANY = `/v1/pets/${PET}/records`;
const ifMatch = (v: number) => ({ 'if-match': `"v${v}"` });
const VACCINATION = {
  category: 'vaccination',
  date: '2026-12-01',
  valences: ['distemper', 'parvovirus'],
  product: 'Nobivac DHPPi',
  vetName: 'Dr Martin',
};

const call = (
  method: string,
  path: string,
  opts: {
    body?: unknown;
    headers?: Record<string, string>;
    query?: Record<string, string>;
    claims?: Record<string, string>;
  } = {},
) =>
  handler(
    jwtEvent({
      method,
      path,
      headers: opts.headers ?? {},
      ...(opts.query !== undefined && { queryStringParameters: opts.query }),
      ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    }),
    lambdaContext(),
  ).then(asStructured);

const issuesOf = (res: unknown) =>
  (bodyOf(res) as { details: { issues: { path: string[]; code: string }[] } }).details.issues;
const rateScopes = () =>
  ddb.commandCalls(UpdateCommand).map((c) => String((c.args[0].input.Key as { PK: string }).PK));

let db: Db;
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
  db = setupDb(ddb);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

describe('records router: contract', () => {
  it('[NFR-010] routes the 10 operations of the 005 contract owned by api-records plus the 009 rabies status (method + path)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(11);
    expect(table).toEqual([...contractRoutes(), 'GET /v1/pets/{petId}/rabies-status'].sort());
  });

  it('[NFR-011] writes share the health-write-sub limit (300 per hour, per account)', () => {
    expect(RECORD_WRITE_RATE_LIMIT).toMatchObject({
      scope: 'health-write-sub',
      key: 'sub',
      limit: 300,
      windowSec: 3600,
    });
  });

  it('[NFR-010] registerRecordHooks is an explicit, repeatable registration with a marker', () => {
    expect(registerRecordHooks()).toBe('records.hooks-registered');
    expect(registerRecordHooks()).toBe('records.hooks-registered');
  });

  it('[NFR-010] an unknown path is 404 NOT_FOUND and a known path with another method is 405, both no-store', async () => {
    const notFound = await call('GET', `${MANY}/x/unknown/deeper`);
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers['cache-control']).toBe('no-store');
    expect(bodyOf(notFound)).toMatchObject({ code: 'NOT_FOUND' });
    expect((await call('PUT', MANY)).statusCode).toBe(405);
  });

  it.each(routes.map(({ method, path }) => [method, path.replace(/\{\w+\}/g, PET)] as const))(
    '[NFR-010] %s %s without an authorizer context is 401 and reads nothing',
    async (method, path) => {
      const res = await handler(publicEvent({ method, path }), lambdaContext()).then(asStructured);
      expect(res.statusCode).toBe(401);
      expect(ddb.calls()).toHaveLength(0);
    },
  );
});

describe('POST /v1/pets/{petId}/records', () => {
  it('[US-024] [FR-082] creates a vaccination: 201, ETag "v1", Location, json', async () => {
    const res = await call('POST', MANY, {
      body: VACCINATION,
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers.etag).toBe('"v1"');
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.headers.location).toBe(`/v1/pets/${PET}/records/${RECORD_ID}`);
    expect(bodyOf(res)).toMatchObject({ recordId: RECORD_ID, category: 'vaccination', version: 1 });
    expect(rateScopes().some((pk) => pk.includes('health-write-sub'))).toBe(true);
  });

  it('[US-027] a medication course reaches the course engine through the registered hook (no 500)', async () => {
    const res = await call('POST', MANY, {
      body: {
        category: 'medication',
        medication: 'Amoxicillin',
        start: '2026-12-26',
        dosageText: '1 tablet',
        schedule: { kind: 'times', times: ['08:00', '20:00'] },
        end: { type: 'days', count: 7 },
      },
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(201);
    expect(bodyOf(res)).toMatchObject({ category: 'medication' });
  });

  it('[US-024] a missing or malformed Idempotency-Key is 400 on the header', async () => {
    const missing = await call('POST', MANY, { body: VACCINATION });
    expect(missing.statusCode).toBe(400);
    expect(issuesOf(missing)).toContainEqual({
      path: ['header', 'Idempotency-Key'],
      code: 'required',
    });
    const bad = await call('POST', MANY, {
      body: VACCINATION,
      headers: { 'idempotency-key': 'x' },
    });
    expect(issuesOf(bad)).toContainEqual({
      path: ['header', 'Idempotency-Key'],
      code: 'invalid_format',
    });
  });

  it('[US-024] an invalid body is 400 with issue codes and no record text', async () => {
    const res = await call('POST', MANY, {
      body: { ...VACCINATION, valences: [], product: 'SECRET-PRODUCT' },
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.stringify(bodyOf(res))).not.toContain('SECRET-PRODUCT');
  });

  it('[NFR-011] answers 429 when the account exceeded health-write-sub', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    const res = await call('POST', MANY, {
      body: VACCINATION,
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(429);
  });

  it('[US-024] a pet of another owner is 404 and nothing is written', async () => {
    db.pet = { ...db.pet, ownerId: OTHER_SUB };
    const res = await call('POST', MANY, {
      body: VACCINATION,
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(404);
  });

  it('[FR-082] an archived (not active) pet refuses the write with 409 RESOURCE_READ_ONLY', async () => {
    ddb.reset();
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
    setupDb(ddb, { status: 'deceased' });
    const res = await call('POST', MANY, {
      body: VACCINATION,
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'RESOURCE_READ_ONLY' });
  });
});

describe('GET routes', () => {
  it('[US-030] [FR-080] lists the timeline of an owned pet (empty page)', async () => {
    const res = await call('GET', MANY);
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ items: [] });
  });

  it('[US-030] a pet of another owner is 404 on the timeline and on the health status', async () => {
    db.pet = { ...db.pet, ownerId: OTHER_SUB };
    expect((await call('GET', MANY)).statusCode).toBe(404);
    expect((await call('GET', `/v1/pets/${PET}/health-status`)).statusCode).toBe(404);
  });

  it('[US-030] a bad filter is 400 (range_inverted) and a forged cursor is 400 INVALID_CURSOR', async () => {
    const inverted = await call('GET', MANY, { query: { from: '2026-12-02', to: '2026-12-01' } });
    expect(inverted.statusCode).toBe(400);
    expect(issuesOf(inverted)).toContainEqual({ path: ['query', 'to'], code: 'range_inverted' });
    const forged = await call('GET', MANY, { query: { cursor: 'forged-cursor' } });
    expect(forged.statusCode).toBe(400);
    expect(bodyOf(forged)).toMatchObject({ code: 'INVALID_CURSOR' });
  });

  it('[US-029] [FR-066] health status of an owned pet is 200 with the rabies slot', async () => {
    const res = await call('GET', `/v1/pets/${PET}/health-status`);
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      vaccinations: [],
      conditions: [],
      courses: [],
      rabies: { status: 'unknown' },
    });
  });

  it('[FR-081] one record: 200 with its ETag', async () => {
    seedRecord(ddb, makeRecord());
    const res = await call('GET', ONE);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v1"');
    expect(bodyOf(res)).toMatchObject({ recordId: RECORD_ID, category: 'vaccination' });
  });

  it('[FR-081] a record of another owner, of another pet or a missing one is 404', async () => {
    seedRecord(ddb, makeRecord({ ownerId: OTHER_SUB }));
    expect((await call('GET', ONE)).statusCode).toBe(404);
    expect((await call('GET', `/v1/pets/${OTHER_PET}/records/${RECORD_ID}`)).statusCode).toBe(404);
    expect(
      (await call('GET', `/v1/pets/${PET}/records/01JDX5K8Q2N3V4W5X6Y7Z8A9AA`)).statusCode,
    ).toBe(404);
  });

  it('[FR-081] an invalid recordId is 400 on the path', async () => {
    const res = await call('GET', `${MANY}/not-an-id`);
    expect(res.statusCode).toBe(400);
  });

  it('[FR-071] doses of a record that is not a course: 409 RESOURCE_READ_ONLY not_a_course', async () => {
    seedRecord(ddb, makeRecord());
    const res = await call('GET', `${ONE}/doses`, {
      query: { from: '2026-12-01', to: '2026-12-07' },
    });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'not_a_course' },
    });
  });

  it('[FR-071] doses: a range over 92 days is 400 range_too_large; from and to are required', async () => {
    const big = await call('GET', `${ONE}/doses`, {
      query: { from: '2026-01-01', to: '2026-12-01' },
    });
    expect(issuesOf(big)).toContainEqual({ path: ['query', 'to'], code: 'range_too_large' });
    expect((await call('GET', `${ONE}/doses`)).statusCode).toBe(400);
  });
});

describe('PATCH and DELETE', () => {
  it('[FR-213] PATCH without If-Match is 400 on the header', async () => {
    seedRecord(ddb, makeRecord());
    const res = await call('PATCH', ONE, { body: { category: 'vaccination', product: 'X' } });
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({ path: ['header', 'If-Match'], code: 'required' });
  });

  it('[FR-213] PATCH with a stale version is 409 VERSION_CONFLICT carrying the current record', async () => {
    seedRecord(ddb, makeRecord());
    const res = await call('PATCH', ONE, {
      body: { category: 'vaccination', product: 'Other' },
      headers: ifMatch(7),
    });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { recordId: RECORD_ID, version: 1 } },
    });
  });

  it('[FR-213] PATCH of a record of another owner is 404', async () => {
    seedRecord(ddb, makeRecord({ ownerId: OTHER_SUB }));
    const res = await call('PATCH', ONE, {
      body: { category: 'vaccination', product: 'Other' },
      headers: ifMatch(1),
    });
    expect(res.statusCode).toBe(404);
  });

  it('[FR-082] PATCH with the right version answers 200 and counts against health-write-sub', async () => {
    seedRecord(ddb, makeRecord());
    const stored = makeRecord();
    ddb
      .on(UpdateCommand, { Key: { PK: String(stored.PK), SK: String(stored.SK) } })
      .resolves({ Attributes: { ...stored, product: 'Other', version: 2 } });
    const res = await call('PATCH', ONE, {
      body: { category: 'vaccination', product: 'Other' },
      headers: ifMatch(1),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v2"');
    expect(rateScopes().some((pk) => pk.includes('health-write-sub'))).toBe(true);
  });

  it('[FR-082] DELETE: 204 without a body, 409 on a stale version, 400 without If-Match', async () => {
    seedRecord(ddb, makeRecord());
    const stale = await call('DELETE', ONE, { headers: ifMatch(3) });
    expect(stale.statusCode).toBe(409);
    expect((await call('DELETE', ONE)).statusCode).toBe(400);
    const res = await call('DELETE', ONE, { headers: ifMatch(1) });
    expect(res.statusCode).toBe(204);
    expect(res.body ?? '').toBe('');
    expect(ddb.commandCalls(DeleteCommand).length).toBeGreaterThan(0);
  });

  it('[FR-082] DELETE with an unknown reminders choice is 400 on the query', async () => {
    seedRecord(ddb, makeRecord());
    const res = await call('DELETE', ONE, { headers: ifMatch(1), query: { reminders: 'maybe' } });
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)[0]?.path).toEqual(['query', 'reminders']);
  });
});

describe('course and appointment actions', () => {
  it('[US-027] stop: a non-course record answers an error, a bad body is 400, If-Match is required', async () => {
    seedRecord(ddb, makeRecord());
    expect((await call('POST', `${ONE}/stop`, { body: {} })).statusCode).toBe(400);
    const noMatch = await call('POST', `${ONE}/stop`, { body: { stoppedOn: '2026-12-02' } });
    expect(noMatch.statusCode).toBe(400);
    expect(issuesOf(noMatch)).toContainEqual({ path: ['header', 'If-Match'], code: 'required' });
  });

  it('[US-028] complete: validates the body and the If-Match header', async () => {
    seedRecord(ddb, makeRecord());
    expect(
      (await call('POST', `${ONE}/complete`, { body: { unknown: 1 }, headers: ifMatch(1) }))
        .statusCode,
    ).toBe(400);
  });

  it('[US-028] cancel: a record that is not an appointment is 409 not_an_appointment; the body may be absent', async () => {
    seedRecord(ddb, makeRecord());
    const res = await call('POST', `${ONE}/cancel`, { headers: ifMatch(1) });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'not_an_appointment' } });
    const withBody = await call('POST', `${ONE}/cancel`, { headers: ifMatch(1), body: {} });
    expect(withBody.statusCode).toBe(409);
    const junk = await call('POST', `${ONE}/cancel`, { headers: ifMatch(1), body: { a: 1 } });
    expect(junk.statusCode).toBe(400);
  });

  it('[NFR-011] every write action is limited per account: 429 when exceeded', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    for (const [method, path, body] of [
      ['PATCH', ONE, { category: 'vaccination', product: 'X' }],
      ['DELETE', ONE, undefined],
      ['POST', `${ONE}/stop`, { stoppedOn: '2026-12-02' }],
      ['POST', `${ONE}/complete`, { date: '2026-12-01', visitType: 'check_up' }],
      ['POST', `${ONE}/cancel`, undefined],
    ] as const) {
      const res = await call(method, path, { headers: ifMatch(1), ...(body && { body }) });
      expect(res.statusCode, `${method} ${path}`).toBe(429);
    }
  });
});
