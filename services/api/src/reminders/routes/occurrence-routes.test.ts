// Tests of the occurrence routes [US-032] [US-034] [US-035] [FR-086] [FR-088] [FR-093] [FR-094] [FR-095] [FR-096]
// [NFR-034] (T016). The domain rules are covered by occurrences.test.ts; here: the HTTP contract (validation,
// If-Match, Idempotency-Key, ETag, replay header, 401/404/409 mapping).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accessClaims,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../../platform/middleware/session-guard.ts';
import { httpRouter } from '../../platform/router.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { doneKeyHash } from '../occurrences.ts';
import {
  NOW,
  OTHER_SUB,
  PET,
  SERIES,
  SUB,
  installDb,
  makeOcc,
  makeSeries,
  newDb,
  occId,
  seed,
  type Db,
} from '../test-helpers.ts';
import { occurrenceRoutes, setOccurrenceRouteDeps } from './occurrence-routes.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const handler = withPlatform(httpRouter(occurrenceRoutes));
const KEY = 'done-key-0123456789ab';
let db: Db;

const call = (
  method: string,
  occurrenceId: string,
  suffix = '',
  options: { body?: unknown; headers?: Record<string, string>; claims?: boolean } = {},
) =>
  handler(
    jwtEvent({
      method,
      path: `/v1/occurrences/${occurrenceId}${suffix}`,
      pathParameters: { occurrenceId },
      headers: options.headers ?? {},
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
      claims: accessClaims(),
    }),
    lambdaContext(),
  ).then(asStructured);

const writes = () => ddb.commandCalls(TransactWriteCommand).length;
const IF1 = { 'if-match': '"v1"' };
const IDEM = { 'idempotency-key': KEY };

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  Object.assign(process.env, {
    MAIN_TABLE_NAME: 'main',
    AWS_REGION: 'eu-west-1',
    AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
    AWS_SECRET_ACCESS_KEY: 'secret',
  });
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  setOccurrenceRouteDeps({ now: () => NOW });
  db = newDb();
  installDb(ddb, db);
  seed(db, makeSeries(), makeOcc(1));
});

describe('GET /v1/occurrences/{occurrenceId}', () => {
  it('[FR-086] returns the materialised occurrence with its ETag and no internal field', async () => {
    const res = await call('GET', occId(1));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v1"');
    const body = bodyOf(res) as Record<string, unknown>;
    expect(body).toMatchObject({
      occurrence: { occurrenceId: occId(1), projected: false },
      current: true,
    });
    expect(body).not.toHaveProperty('etagVersion');
    expect(body.actions).toContain('done');
  });

  it('[FR-083] a projected occurrence uses the series version as ETag', async () => {
    db.series[SERIES] = makeSeries({ version: 4 });
    const res = await call('GET', occId(3));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v4"');
    expect(bodyOf(res)).toMatchObject({ occurrence: { projected: true, seq: 3 }, current: false });
  });

  it('[NFR-010] a foreign pet is 404', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    const res = await call('GET', occId(1));
    expect(res.statusCode).toBe(404);
    expect(bodyOf(res)).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-010] an unknown series is 404', async () => {
    delete db.series[SERIES];
    expect((await call('GET', occId(1))).statusCode).toBe(404);
  });

  it('[FR-086] a malformed id is 400 with the path issue', async () => {
    const res = await call('GET', 'not-an-id');
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [{ path: ['path', 'occurrenceId'] }] },
    });
  });

  it('[NFR-010] a request without a JWT is 401', async () => {
    const event = jwtEvent({
      method: 'GET',
      path: `/v1/occurrences/${occId(1)}`,
      pathParameters: { occurrenceId: occId(1) },
    });
    (event.requestContext as { authorizer?: unknown }).authorizer = undefined;
    const res = asStructured(await handler(event, lambdaContext()));
    expect(res.statusCode).toBe(401);
  });
});

describe('POST /v1/occurrences/{occurrenceId}/done', () => {
  const done = (headers: Record<string, string> = IDEM, body?: unknown) =>
    call('POST', occId(1), '/done', { headers, ...(body !== undefined && { body }) });

  it('[FR-093] [US-034] completes the occurrence and returns the next one', async () => {
    const res = await done(IDEM, { completedOn: '2026-12-03' });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['idempotent-replay']).toBeUndefined();
    expect(res.headers?.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({
      occurrence: { state: 'done', completedOn: '2026-12-03' },
      next: { seq: 2 },
      recordPrefill: { category: 'antiparasitic', reminderSeriesId: SERIES },
    });
    expect(writes()).toBe(1);
  });

  it('[FR-093] no body means completed today', async () => {
    const res = await done();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ occurrence: { completedOn: '2026-12-24' } });
  });

  it('[NFR-034] a missing Idempotency-Key is 400 and nothing is written', async () => {
    const res = await done({});
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['header', 'Idempotency-Key'], code: 'required' }] },
    });
    expect(writes()).toBe(0);
  });

  it('[NFR-034] a malformed Idempotency-Key is 400', async () => {
    const res = await done({ 'idempotency-key': 'short' });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['header', 'Idempotency-Key'], code: 'invalid_format' }] },
    });
  });

  it('[FR-093] does not need If-Match', async () => {
    expect((await done(IDEM)).statusCode).toBe(200);
  });

  it('[FR-093] an unknown body field is 400', async () => {
    const res = await done(IDEM, { completedOn: '2026-12-03', extra: 1 });
    expect(res.statusCode).toBe(400);
  });

  it('[FR-093] a future completion date is 400 date_in_future', async () => {
    const res = await done(IDEM, { completedOn: '2026-12-25' });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['body', 'completedOn'], code: 'date_in_future' }] },
    });
  });

  it('[NFR-034] the same key on a done occurrence is a replay: 200 with Idempotent-Replay, no write', async () => {
    db.series[SERIES] = makeSeries({ currentSeq: 2, anchorDate: '2026-12-03', version: 2 });
    db.occurrences[`${SERIES}#1`] = makeOcc(1, {
      state: 'done',
      completedOn: '2026-12-03',
      doneKey: doneKeyHash(SUB, KEY),
      version: 2,
    });
    db.occurrences[`${SERIES}#2`] = makeOcc(2, { dueDate: '2027-03-03' });
    const res = await done();
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['idempotent-replay']).toBe('true');
    expect(bodyOf(res)).toMatchObject({ occurrence: { state: 'done' }, next: { seq: 2 } });
    expect(writes()).toBe(0);
  });

  it('[NFR-034] another key on a done occurrence is 409 VERSION_CONFLICT with the occurrence', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, {
      state: 'done',
      doneKey: doneKeyHash(SUB, 'other-key-0123456789'),
      version: 2,
    });
    const res = await done();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { state: 'done', seq: 1 } },
    });
  });

  it('[FR-093] a skipped occurrence is 409 RESOURCE_READ_ONLY occurrence_closed', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'skipped', version: 2 });
    const res = await done();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'occurrence_closed' },
    });
  });

  it('[FR-093] a projected occurrence is 409 occurrence_not_current', async () => {
    const res = await call('POST', occId(3), '/done', { headers: IDEM });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'occurrence_not_current' } });
  });

  it('[FR-054] an archived pet is 409 pet_not_active', async () => {
    db.pet = { ...db.pet!, status: 'deceased' };
    const res = await done();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'pet_not_active' } });
  });

  it('[NFR-010] a foreign pet is 404', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    expect((await done()).statusCode).toBe(404);
  });

  it('[NFR-011] counts one hit against the reminder write budget', async () => {
    await done();
    const hit = ddb
      .commandCalls(UpdateCommand)
      .find((c) => JSON.stringify(c.args[0].input.Key).includes('reminder-write-sub'));
    expect(hit).toBeDefined();
  });
});

describe('POST /v1/occurrences/{occurrenceId}/snooze and DELETE', () => {
  const snooze = (body: unknown, headers: Record<string, string> = IF1) =>
    call('POST', occId(1), '/snooze', { headers, body });

  it('[FR-094] [US-034] a preset snoozes and returns the new ETag', async () => {
    const res = await snooze({ preset: '1w' });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({
      occurrence: { snoozed: true, snoozedUntil: '2026-12-31', dueDate: '2026-12-01' },
    });
  });

  it('[FR-094] a missing If-Match is 400', async () => {
    const res = await snooze({ preset: '1d' }, {});
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['header', 'If-Match'], code: 'required' }] },
    });
  });

  it('[FR-094] a malformed If-Match is 400', async () => {
    const res = await snooze({ preset: '1d' }, { 'if-match': 'abc' });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['header', 'If-Match'], code: 'invalid_format' }] },
    });
  });

  it('[FR-094] an invalid body is 400', async () => {
    expect((await snooze({ preset: '2d' })).statusCode).toBe(400);
    expect((await snooze({})).statusCode).toBe(400);
  });

  it('[FR-094] a stale If-Match is 409 VERSION_CONFLICT with the current occurrence', async () => {
    const res = await snooze({ preset: '1d' }, { 'if-match': '"v7"' });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { seq: 1 } },
    });
  });

  it('[FR-094] a closed occurrence is 409 occurrence_closed', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'done', version: 1 });
    const res = await snooze({ preset: '1d' });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'occurrence_closed' } });
  });

  it('[FR-094] DELETE ends the snooze and needs If-Match', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { snoozedUntil: '2026-12-31' });
    expect((await call('DELETE', occId(1), '/snooze')).statusCode).toBe(400);
    const res = await call('DELETE', occId(1), '/snooze', { headers: IF1 });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBeDefined();
    expect(bodyOf(res)).toMatchObject({ occurrence: { snoozed: false } });
  });
});

describe('POST /v1/occurrences/{occurrenceId}/skip', () => {
  const skip = (headers: Record<string, string> = IF1, body?: unknown) =>
    call('POST', occId(1), '/skip', { headers, ...(body !== undefined && { body }) });

  it('[FR-095] skips the current occurrence and schedules the next one', async () => {
    const res = await skip(IF1, { reason: 'travelling' });
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      occurrence: { state: 'skipped', skipReason: 'travelling' },
      next: { seq: 2 },
    });
  });

  it('[FR-095] works without a body and requires If-Match', async () => {
    expect((await skip()).statusCode).toBe(200);
    ddb.resetHistory();
    expect((await skip({})).statusCode).toBe(400);
  });

  it('[FR-095] a reason over 200 characters is 400 too_long', async () => {
    const res = await skip(IF1, { reason: 'x'.repeat(201) });
    expect(res.statusCode).toBe(400);
    expect(bodyOf(res)).toMatchObject({
      details: { issues: [{ path: ['body', 'reason'], code: 'too_long' }] },
    });
  });

  it('[FR-095] a stale version is 409', async () => {
    expect((await skip({ 'if-match': '"v9"' })).statusCode).toBe(409);
  });

  it('[FR-095] a projected occurrence is materialised as skipped with the series version as If-Match', async () => {
    const res = await call('POST', occId(3), '/skip', { headers: IF1 });
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({
      occurrence: { seq: 3, state: 'skipped', projected: false },
    });
  });

  it('[FR-054] an archived pet is 409 pet_not_active', async () => {
    db.pet = { ...db.pet!, status: 'archived' };
    const res = await skip();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'pet_not_active' } });
  });
});

describe('POST /v1/occurrences/{occurrenceId}/reschedule', () => {
  const reschedule = (body: unknown, headers: Record<string, string> = IF1) =>
    call('POST', occId(1), '/reschedule', { headers, body });

  it('[FR-088] [US-035] moves the occurrence', async () => {
    const res = await reschedule({ dueDate: '2026-12-30', dueTime: '08:30' });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({ occurrence: { dueDate: '2026-12-30', dueTime: '08:30' } });
  });

  it('[FR-088] an invalid date or time is 400', async () => {
    expect((await reschedule({ dueDate: '2026-02-30' })).statusCode).toBe(400);
    expect((await reschedule({ dueDate: '2026-12-30', dueTime: '25:00' })).statusCode).toBe(400);
    expect((await reschedule({})).statusCode).toBe(400);
  });

  it('[FR-088] a missing If-Match is 400 and a stale one is 409', async () => {
    expect((await reschedule({ dueDate: '2026-12-30' }, {})).statusCode).toBe(400);
    expect((await reschedule({ dueDate: '2026-12-30' }, { 'if-match': '"v5"' })).statusCode).toBe(
      409,
    );
  });

  it('[FR-088] a closed occurrence is 409 occurrence_closed', async () => {
    db.occurrences[`${SERIES}#1`] = makeOcc(1, { state: 'skipped', version: 1 });
    const res = await reschedule({ dueDate: '2026-12-30' });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'occurrence_closed' } });
  });
});

describe('PATCH /v1/occurrences/{occurrenceId}', () => {
  const patch = (body: unknown, headers: Record<string, string> = IF1) =>
    call('PATCH', occId(1), '', { headers, body });

  it('[FR-096] edits this occurrence', async () => {
    const res = await patch({ scope: 'this', changes: { title: 'Vermifuge bis' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({ occurrence: { title: 'Vermifuge bis' } });
  });

  it('[FR-096] empty changes and fields not allowed for `this` are 400', async () => {
    const empty = await patch({ scope: 'this', changes: {} });
    expect(empty.statusCode).toBe(400);
    expect(bodyOf(empty)).toMatchObject({
      details: { issues: [{ path: ['body', 'changes'], code: 'no_changes' }] },
    });
    const bad = await patch({ scope: 'this', changes: { category: 'medication' } });
    expect(bad.statusCode).toBe(400);
    expect(bodyOf(bad)).toMatchObject({
      details: { issues: [{ code: 'field_not_allowed_for_scope' }] },
    });
  });

  it('[FR-096] a missing If-Match is 400 and a stale one is 409', async () => {
    const body = { scope: 'this', changes: { title: 'x' } };
    expect((await patch(body, {})).statusCode).toBe(400);
    expect((await patch(body, { 'if-match': '"v8"' })).statusCode).toBe(409);
  });

  it('[NFR-010] a foreign pet is 404', async () => {
    db.pet = { ...db.pet!, ownerId: OTHER_SUB };
    expect((await patch({ scope: 'this', changes: { title: 'x' } })).statusCode).toBe(404);
  });

  it('[NFR-010] the pet id of the path is checked: an id of another pet is 404', async () => {
    const other = `01JDX5K8Q2N3V4W5X6Y7Z8A9BD.${SERIES}.000001`;
    expect(other.startsWith(PET)).toBe(false);
    const res = await call('PATCH', other, '', {
      headers: IF1,
      body: { scope: 'this', changes: { title: 'x' } },
    });
    expect(res.statusCode).toBe(404);
  });
});
