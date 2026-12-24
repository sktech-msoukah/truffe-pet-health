// Tests of the weight log routes [US-023] [FR-059] [FR-060] [NFR-011] [NFR-023] [NFR-034] (CL-14).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- JSON bodies are untyped in tests */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { setManifestForTests } from '@truffe-pet-health/shared/legal/manifest';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import { clearSessionCache } from '../platform/middleware/session-guard.ts';
import {
  SUB,
  asStructured,
  bodyOf,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { addWeightRoute, deleteWeightRoute, listWeights, updateWeightRoute } from './weights.ts';

const ddb = mockClient(DynamoDBDocumentClient);

// Reserved-word guard (NFR-006): every command a test sent must keep names in ExpressionAttributeNames.
afterEach(() => expectAllCommandsSafe(ddb));
const PET = '8ABCDEFGHJKMNPQRSTVWXYZ012';
const WID = '4Q7Z2M9C1K8T3N6V0B5X2R7W1H';
const OTHER = '7c0d1e2f-3a4b-4c5d-8e6f-0a1b2c3d4e5f';
const NOW = '2026-12-23T10:00:00.000Z';

const profile = {
  status: 'active',
  tokensValidAfter: '2025-01-01T00:00:00.000Z',
  language: 'fr',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  version: 1,
};
let pet: Record<string, unknown>;
let owner: Record<string, unknown>;

const stored = (over: Record<string, unknown> = {}) => ({
  PK: `PET#${PET}`,
  SK: `WEIGHT#${WID}`,
  ownerId: SUB,
  date: '2026-11-20',
  kg: 23.4,
  createdAt: NOW,
  updatedAt: NOW,
  version: 1,
  ...over,
});

const handlers = {
  list: withPlatform(listWeights),
  add: withPlatform(addWeightRoute),
  put: withPlatform(updateWeightRoute),
  del: withPlatform(deleteWeightRoute),
};
const call = (
  h: keyof typeof handlers,
  opts: {
    body?: unknown;
    headers?: Record<string, string>;
    query?: Record<string, string>;
    wid?: boolean;
  },
) =>
  handlers[h](
    jwtEvent({
      method: { list: 'GET', add: 'POST', put: 'PUT', del: 'DELETE' }[h],
      path: `/v1/pets/${PET}/weights${opts.wid === true ? `/${WID}` : ''}`,
      pathParameters: { petId: PET, ...(opts.wid === true ? { weightId: WID } : {}) },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
      ...(opts.headers === undefined ? {} : { headers: opts.headers }),
      ...(opts.query === undefined ? {} : { queryStringParameters: opts.query }),
    }),
    lambdaContext(),
  );
const res = (r: unknown) => {
  const s = asStructured(r);
  return { status: s.statusCode, headers: s.headers ?? {}, body: bodyOf(s) as any };
};
const add = (body: unknown, key = 'key-12345678') =>
  call('add', { body, headers: { 'idempotency-key': key } });
const put = (body: unknown, ifMatch = '"v1"') =>
  call('put', { body, wid: true, headers: { 'if-match': ifMatch } });
const del = (ifMatch = '"v1"') => call('del', { wid: true, headers: { 'if-match': ifMatch } });

const cancelled = (reasons: { Code: string; Item?: Record<string, unknown> }[]) =>
  Object.assign(new Error('cancelled'), {
    name: 'TransactionCanceledException',
    CancellationReasons: reasons,
  });
const wire = (o: Record<string, string | number>) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? { N: String(v) } : { S: v }]),
  );
const OK = { Code: 'None' };

beforeEach(() => {
  ddb.reset();
  clearSessionCache();
  setManifestForTests([]);
  resetAppLimitsCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.AUDIT_TABLE_NAME = 'audit';
  setDefaultRateLimitDeps(() => ({
    client: DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  pet = { PK: `PET#${PET}`, SK: 'META', ownerId: SUB, status: 'active', weightCount: 3 };
  owner = {};
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    if (input.Key.SK === 'PROFILE') return { Item: { ...profile, ...owner } };
    if (input.Key.SK === 'META') return { Item: pet };
    return {};
  });
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({ Attributes: stored({ version: 2 }) });
  ddb.on(QueryCommand).resolves({ Items: [] });
});
afterEach(() => {
  vi.useRealTimers();
  setManifestForTests(undefined);
});

const txItems = () => ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;

describe('GET weights', () => {
  it('[FR-060] lists oldest first through LSI1 with count, max and readOnly', async () => {
    ddb.on(QueryCommand).resolves({ Items: [stored()] });
    const r = res(await call('list', { query: { from: '2026-01-01', to: '2026-12-31' } }));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      items: [
        { weightId: WID, date: '2026-11-20', kg: 23.4, version: 1, createdAt: NOW, updatedAt: NOW },
      ],
      count: 3,
      max: 1000,
      readOnly: false,
    });
    const q = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(q.IndexName).toBe('LSI1');
    expect(q.ExpressionAttributeValues).toMatchObject({
      ':lo': 'WEIGHT#2026-01-01',
      ':hi': 'WEIGHT#2026-12-31#~',
    });
  });

  it('[FR-060] reads all pages', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [stored()], LastEvaluatedKey: { PK: 'x' } })
      .resolvesOnce({ Items: [stored({ SK: 'WEIGHT#2' })] });
    const r = res(await call('list', {}));
    expect(r.body.items).toHaveLength(2);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(2);
  });

  it('[FR-059] readOnly is true for a deceased pet', async () => {
    pet.status = 'deceased';
    expect(res(await call('list', {})).body.readOnly).toBe(true);
  });

  it('[NFR-010] 404 for a pet of another owner and 400 for from > to', async () => {
    pet.ownerId = OTHER;
    expect(res(await call('list', {})).status).toBe(404);
    pet.ownerId = SUB;
    expect(
      res(await call('list', { query: { from: '2026-12-01', to: '2026-01-01' } })).status,
    ).toBe(400);
  });
});

describe('POST weights', () => {
  it('[FR-059] creates with 003-J, deterministic id, one decimal and 201', async () => {
    const r = res(await add({ date: '2026-11-20', kg: 23.4, note: 'after walk' }));
    expect(r.status).toBe(201);
    expect(r.headers.etag).toBe('"v1"');
    expect(r.body).toMatchObject({ date: '2026-11-20', kg: 23.4, note: 'after walk', version: 1 });
    const again = res(await add({ date: '2026-11-20', kg: 23.4 }));
    expect(again.body.weightId).toBe(r.body.weightId);
    const [put0, upd] = txItems();
    expect(put0!.Put!.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(put0!.Put!.Item!.LSI1SK).toBe(`WEIGHT#2026-11-20#${r.body.weightId}`);
    expect(upd!.Update!.UpdateExpression).toBe('ADD weightCount :one');
    expect(upd!.Update!.ExpressionAttributeValues).toMatchObject({ ':max': 1000 });
  });

  it.each([0, 150.1, 23.45, -1])('[FR-059] rejects kg %s', async (kg) => {
    expect(res(await add({ date: '2026-11-20', kg })).status).toBe(400);
  });

  it('[FR-059] accepts 0.1 and 150 and 23', async () => {
    for (const kg of [0.1, 150, 23])
      expect(
        res(await add({ date: '2026-11-20', kg }, `key-${String(kg).replace('.', '_')}-abcd`))
          .status,
      ).toBe(201);
  });

  it('[NFR-023] rejects a future date in the owner zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
    const r = res(await add({ date: '2026-12-24', kg: 5 }));
    expect(r.status).toBe(400);
    expect(r.body.details.issues).toEqual([{ path: ['body', 'date'], code: 'date_in_future' }]);
  });

  it('[NFR-023] accepts a date that is already today in Auckland', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
    owner.timeZone = 'Pacific/Auckland';
    expect(res(await add({ date: '2026-12-24', kg: 5 })).status).toBe(201);
  });

  it('[NFR-034] requires a valid Idempotency-Key', async () => {
    const r = res(await call('add', { body: { date: '2026-11-20', kg: 5 } }));
    expect(r.status).toBe(400);
  });

  it('[NFR-034] replay returns the stored entry with 200', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: wire({ ...stored(), version: 1 }) },
          OK,
        ]),
      );
    const r = res(await add({ date: '2026-11-20', kg: 23.4 }));
    expect(r.status).toBe(200);
    expect(r.headers['idempotent-replay']).toBe('true');
    expect(r.body.weightId).toBe(WID);
  });

  it('[CL-14] the 1,001st entry is refused with LIMIT_REACHED', async () => {
    pet.weightCount = 1000;
    ddb.on(TransactWriteCommand).rejects(
      cancelled([
        OK,
        {
          Code: 'ConditionalCheckFailed',
          Item: wire({ ownerId: SUB, status: 'active', weightCount: 1000 }),
        },
      ]),
    );
    const r = res(await add({ date: '2026-11-20', kg: 5 }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('LIMIT_REACHED');
    expect(r.body.details).toEqual({ limit: 'weight_entries', max: 1000 });
  });

  it('[CL-14] retries once when the fresh limit was raised', async () => {
    ddb.on(GetCommand).callsFake((input: { Key: { SK: string } }) => {
      if (input.Key.SK === 'PROFILE') return { Item: profile };
      if (input.Key.SK === 'META') return { Item: pet };
      return { Item: { maxWeightEntriesPerPet: 2000 } };
    });
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          OK,
          {
            Code: 'ConditionalCheckFailed',
            Item: wire({ ownerId: SUB, status: 'active', weightCount: 1000 }),
          },
        ]),
      )
      .resolves({});
    expect(res(await add({ date: '2026-11-20', kg: 5 })).status).toBe(201);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
  });

  it('[FR-059] a deceased pet is read-only (409 RESOURCE_READ_ONLY)', async () => {
    pet.status = 'deceased';
    const r = res(await add({ date: '2026-11-20', kg: 5 }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('RESOURCE_READ_ONLY');
  });

  it('[NFR-010] another owner or a missing pet gives 404', async () => {
    pet.ownerId = OTHER;
    expect(res(await add({ date: '2026-11-20', kg: 5 })).status).toBe(404);
  });

  it('[NFR-034] a transaction conflict is retried then 503, never 409', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, { Code: 'TransactionConflict' }]));
    const r = res(await add({ date: '2026-11-20', kg: 5 }));
    expect(r.status).toBe(503);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
  });
});

describe('PUT weights', () => {
  beforeEach(() => {
    ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
      if (input.Key.SK === 'PROFILE') return { Item: { ...profile, ...owner } };
      if (input.Key.SK === 'META') return { Item: pet };
      return { Item: stored({ version: 2, date: '2026-11-25', kg: 24 }) };
    });
  });

  it('[FR-059] edits and moves the LSI1 key', async () => {
    const r = res(await put({ date: '2026-11-25', kg: 24 }));
    expect(r.status).toBe(200);
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    const input = items[0]!.Update!;
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':lsi': `WEIGHT#2026-11-25#${WID}`,
      ':v': 1,
      ':next': 2,
    });
    expect(input.UpdateExpression).toContain('REMOVE note');
  });

  it('[FR-054] [FR-059] the META status check is in the same write as the edit', async () => {
    await put({ date: '2026-11-25', kg: 24 });
    const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
    expect(items[1]!.ConditionCheck!.ConditionExpression).toContain('#status = :active');
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { Code: 'None' },
          { Code: 'ConditionalCheckFailed', Item: wire({ ownerId: SUB, status: 'deceased' }) },
        ]),
      );
    expect(res(await put({ date: '2026-11-25', kg: 24 })).body.code).toBe('RESOURCE_READ_ONLY');
  });

  it('[NFR-034] requires If-Match', async () => {
    expect(res(await call('put', { body: { date: '2026-11-25', kg: 24 }, wid: true })).status).toBe(
      400,
    );
  });

  it('[NFR-034] stale version gives 409 VERSION_CONFLICT with the current entry', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: wire({ ...stored(), version: 4 }) },
          { Code: 'None' },
        ]),
      );
    const r = res(await put({ date: '2026-11-25', kg: 24 }));
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('VERSION_CONFLICT');
    expect(r.body.details.current.version).toBe(4);
  });

  it('[NFR-010] a missing entry gives 404', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(cancelled([{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }]));
    expect(res(await put({ date: '2026-11-25', kg: 24 })).status).toBe(404);
  });

  it('[NFR-010] [CR2-05] an entry deleted between the write and the read gives 404, not a malformed 200', async () => {
    ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
      if (input.Key.SK === 'PROFILE') return { Item: { ...profile, ...owner } };
      if (input.Key.SK === 'META') return { Item: pet };
      return {};
    });
    expect(res(await put({ date: '2026-11-25', kg: 24 })).status).toBe(404);
  });

  it('[FR-059] deceased pet gives 409 and future date 400', async () => {
    expect(res(await put({ date: '2999-01-01', kg: 24 })).status).toBe(400);
    pet.status = 'rehomed';
    expect(res(await put({ date: '2026-11-25', kg: 24 })).body.code).toBe('RESOURCE_READ_ONLY');
  });
});

describe('DELETE weights', () => {
  it('[FR-059] deletes and decrements weightCount in one transaction', async () => {
    const r = await del();
    expect(asStructured(r).statusCode).toBe(204);
    const [d, u] = txItems();
    expect(d!.Delete!.ExpressionAttributeValues).toMatchObject({ ':v': 1 });
    expect(u!.Update!.UpdateExpression).toBe('ADD weightCount :minusOne');
    expect(u!.Update!.ExpressionAttributeValues).toMatchObject({ ':minusOne': -1 });
  });

  it('[NFR-034] stale version gives 409 with the current entry', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        cancelled([
          { Code: 'ConditionalCheckFailed', Item: wire({ ...stored(), version: 3 }) },
          OK,
        ]),
      );
    const r = res(await del());
    expect(r.status).toBe(409);
    expect(r.body.details.current.version).toBe(3);
  });

  it('[NFR-010] a missing entry gives 404', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([{ Code: 'ConditionalCheckFailed' }, OK]));
    expect(res(await del()).status).toBe(404);
  });

  it('[FR-059] a deceased pet gives 409 RESOURCE_READ_ONLY; foreign pet 404', async () => {
    pet.status = 'deceased';
    expect(res(await del()).body.code).toBe('RESOURCE_READ_ONLY');
    pet.status = 'active';
    pet.ownerId = OTHER;
    expect(res(await del()).status).toBe(404);
  });
});
