// Test fixture (not a test file) of the 010 depth suite T033 [US-054] [US-056] [FR-164] [FR-172] [NFR-004] [NFR-034]. ONE
// in-memory table (the 007 `MemTable` with the 009 transaction evaluator, plus `contains()`) behind the mocked DocumentClient:
// trips, results, pet links, notifications, counters and profiles live in it; the rules catalogue, the pets and their records
// are served by the 010 `TravelDb` fake (the same one the evaluation tests use). Queries on the main table and on LSI1 / GSI2
// are evaluated here (key condition BETWEEN / begins_with, `Limit`, `LastEvaluatedKey`, which is returned as soon as the limit
// is reached, like DynamoDB). The Lambda client of the fan-out is captured, never invoked. Nothing here talks to AWS.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- untyped table rows and mock inputs */
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { marshall } from '@aws-sdk/util-dynamodb';
import { mockClient, type AwsClientStub } from 'aws-sdk-client-mock';
import type { DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient as DocClient } from '@aws-sdk/lib-dynamodb';
import { MemTable } from '../documents/scenarios/world.ts';
import { setTransactSleep } from '../pets/common.ts';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import { resetDocClient } from '../platform/ddb.ts';
import {
  SUB,
  accessClaims,
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { resetRulesCaches } from '../rules/catalog.ts';
import { setRulesClock } from '../rules/common.ts';
import { evaluateTrip } from '../travel/evaluate.ts';
import { setFanoutDeps, type FanoutEvent } from '../travel/fanout.ts';
import { computeResultHash, type ResultCore } from '../travel/hash.ts';
import { setReevaluateDeps } from '../travel/notify.ts';
import { setReevaluatorClock } from '../travel/reevaluator.ts';
import { handler as travelHandler } from '../travel/handler.ts';
import {
  buildLinkItem,
  buildResultItem,
  buildTripItem,
  latestOf,
  type TripFields,
} from '../travel/write.ts';
import {
  addPet,
  addVersions,
  installTravelDb,
  makeVersion,
  newTravelDb,
  type TravelDb,
} from '../travel/test-helpers.ts';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { rulesTransact } from './rules-table.ts';

export type Row = Record<string, any>;

export { addPet, addVersions, makeVersion };

export const OWNER = SUB;
export const REX = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const MIA = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';

export interface TravelWorld {
  table: MemTable;
  db: TravelDb;
  clock: { now: Date; set: (iso: string) => void; advance: (ms: number) => void };
  /** Self-invocations of the fan-out (`InvokeCommand` payloads), in order; `drain` takes them. */
  invoked: FanoutEvent[];
  /** `TransactWriteItems` committed. */
  commits: number;
  /** Fault injection on the next transactions (consumed in order). */
  faults: ('before' | 'after')[];
  /** Every transaction input sent (committed or not). */
  sent: any[];
}

// ---------------------------------------------------------------------------
// Query evaluator (main table, LSI1, GSI2)
// ---------------------------------------------------------------------------

const indexAttrs = (index: string | undefined): [string, string] =>
  index === 'LSI1' ? ['PK', 'LSI1SK'] : index === 'GSI2' ? ['GSI2PK', 'GSI2SK'] : ['PK', 'SK'];

const project = (row: Row, expr: string | undefined, names: Record<string, string> | undefined) => {
  if (expr === undefined) return structuredClone(row);
  const out: Row = {};
  for (const ref of expr.split(',').map((s) => s.trim())) {
    const attr = ref.startsWith('#') ? (names?.[ref] ?? ref) : ref;
    if (row[attr] !== undefined) out[attr] = structuredClone(row[attr]);
  }
  return out;
};

function runQuery(table: MemTable, input: any): { Items: Row[]; LastEvaluatedKey?: Row } {
  const [pkAttr, skAttr] = indexAttrs(input.IndexName);
  const values = input.ExpressionAttributeValues as Record<string, string>;
  const kc: string = input.KeyConditionExpression;
  const between = /BETWEEN\s+(:\w+)\s+AND\s+(:\w+)/.exec(kc);
  const begins = /begins_with\(\s*#?\w+\s*,\s*(:\w+)\s*\)/.exec(kc);
  const tuple = (r: Row): string =>
    `${String(r[skAttr])}\u0000${String(r.PK)}\u0000${String(r.SK)}`;
  let rows = [...table.rows.values()]
    .filter((r) => r[pkAttr] === values[':pk'] && typeof r[skAttr] === 'string')
    .filter((r) => {
      const sk = String(r[skAttr]);
      if (between !== null) return sk >= values[between[1]!]! && sk <= values[between[2]!]!;
      if (begins !== null) return sk.startsWith(values[begins[1]!]!);
      return true;
    })
    .sort((a, b) => (tuple(a) < tuple(b) ? -1 : 1));
  if (input.ScanIndexForward === false) rows.reverse();
  const start = input.ExclusiveStartKey as Row | undefined;
  if (start !== undefined) {
    const mark = tuple({ ...start, [skAttr]: start[skAttr] ?? start.SK });
    rows = rows.filter((r) =>
      input.ScanIndexForward === false ? tuple(r) < mark : tuple(r) > mark,
    );
  }
  const limit: number | undefined = input.Limit;
  const page = limit === undefined ? rows : rows.slice(0, limit);
  const last = page.at(-1);
  // DynamoDB returns a `LastEvaluatedKey` as soon as the limit is reached, even when nothing is left.
  const lek =
    limit !== undefined && page.length >= limit && last !== undefined
      ? Object.fromEntries(
          [...new Set(['PK', 'SK', pkAttr, skAttr])]
            .filter((k) => last[k] !== undefined)
            .map((k) => [k, last[k]]),
        )
      : undefined;
  return {
    Items: page.map((r) => project(r, input.ProjectionExpression, input.ExpressionAttributeNames)),
    ...(lek === undefined ? {} : { LastEvaluatedKey: lek }),
  };
}

// ---------------------------------------------------------------------------
// `contains(#path, :v)` is not in the shared condition evaluator: it is resolved against the pre-state and replaced
// by a constant comparison before the transaction goes through it.
// ---------------------------------------------------------------------------

const CONTAINS = /contains\(\s*(#?\w+)\s*,\s*(:\w+)\s*\)/g;

function withContains(table: MemTable, items: any[]): any[] {
  return items.map((t) => {
    const part = t.Put ?? t.Update ?? t.Delete ?? t.ConditionCheck;
    const expr: string | undefined = part.ConditionExpression;
    if (!expr?.includes('contains(')) return t;
    const key = part.Key ?? { PK: part.Item.PK, SK: part.Item.SK };
    const row = table.get(key.PK, key.SK);
    const values = { ...part.ExpressionAttributeValues, ':__yes': 1, ':__no': 0 };
    const next = expr.replace(CONTAINS, (_m, path: string, v: string) => {
      const attr = path.startsWith('#') ? part.ExpressionAttributeNames[path] : path;
      const list = row?.[attr];
      return Array.isArray(list) && list.includes(part.ExpressionAttributeValues[v])
        ? ':__yes = :__yes'
        : ':__yes = :__no';
    });
    const kind = Object.keys(t)[0]!;
    return {
      [kind]: { ...part, ConditionExpression: next, ExpressionAttributeValues: values },
    };
  });
}

// ---------------------------------------------------------------------------
// The world
// ---------------------------------------------------------------------------

const TRIP_DOMAIN_SK = /^(TRIP#|NOTIF#|NE#|COUNTERS|PROFILE)/;

export function createTravelWorld(ddb: AwsClientStub<DynamoDBDocumentClient>): TravelWorld {
  ddb.reset();
  resetDocClient();
  resetRulesCaches();
  clearSessionCache();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.APP_ENV = 'dev';
  process.env.TRIP_REEVALUATOR_FUNCTION_NAME = 'trip-reevaluator-dev';
  process.env.AWS_REGION = 'eu-west-1';
  process.env.AWS_ACCESS_KEY_ID ??= 'AKIAFAKEFAKEFAKEFAKE';
  process.env.AWS_SECRET_ACCESS_KEY ??= 'fakefakefakefakefakefakefakefakefakefake';
  setTransactSleep(() => Promise.resolve());

  const table = new MemTable();
  const db = newTravelDb();
  const world: TravelWorld = {
    table,
    db,
    clock: {
      now: new Date('2026-12-31T10:00:00.000Z'),
      set(iso) {
        world.clock.now = new Date(iso);
      },
      advance(ms) {
        world.clock.now = new Date(world.clock.now.getTime() + ms);
      },
    },
    invoked: [],
    commits: 0,
    faults: [],
    sent: [],
  };

  // The TravelDb handlers (pets, records, catalogue) are captured, then composed with the table above.
  const inner = new Map<unknown, (input: any) => any>();
  const shim: any = {
    on: (command: unknown) => ({
      callsFake(fn: (input: any) => any) {
        inner.set(command, fn);
      },
    }),
  };
  installTravelDb(shim, db);

  ddb.on(GetCommand).callsFake((input: any) => {
    const { PK, SK } = input.Key;
    const row = table.get(PK, SK);
    if (row !== undefined || TRIP_DOMAIN_SK.test(SK)) {
      return {
        Item:
          row === undefined
            ? undefined
            : project(row, input.ProjectionExpression, input.ExpressionAttributeNames),
      };
    }
    return inner.get(GetCommand)!(input);
  });
  ddb.on(BatchGetCommand).callsFake((input: any) => {
    const [name, spec] = Object.entries<any>(input.RequestItems)[0]!;
    const own = (spec.Keys as { PK: string; SK: string }[]).filter((k) => k.SK.startsWith('TRIP#'));
    const other = (spec.Keys as { PK: string; SK: string }[]).filter(
      (k) => !k.SK.startsWith('TRIP#'),
    );
    const found = own.flatMap((k) => {
      const row = table.get(k.PK, k.SK);
      return row === undefined ? [] : [structuredClone(row)];
    });
    if (other.length > 0) {
      const out = inner.get(BatchGetCommand)!({
        RequestItems: { [name]: { Keys: other } },
      });
      found.push(...(out.Responses[name] as Row[]));
    }
    return { Responses: { [name]: found } };
  });
  ddb.on(QueryCommand).callsFake((input: any) => {
    const v = input.ExpressionAttributeValues ?? {};
    const main =
      input.IndexName === undefined || input.IndexName === 'LSI1' || input.IndexName === 'GSI2';
    const petData =
      input.IndexName === 'LSI2' || v[':ech'] !== undefined || v[':p'] === 'PASSPORT#';
    if (main && !petData) return runQuery(table, input);
    return inner.get(QueryCommand)!(input);
  });
  ddb.on(PutCommand).callsFake((input: any) => {
    table.doPut(input);
    return {};
  });
  ddb.on(DeleteCommand).callsFake((input: any) => {
    table.doDelete(input);
    return {};
  });
  // The platform rate limit counter.
  ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: 1 } }));
  ddb.on(BatchWriteCommand).callsFake((input: any) => {
    for (const [, requests] of Object.entries<any[]>(input.RequestItems)) {
      for (const r of requests) {
        if (r.PutRequest !== undefined) table.put(r.PutRequest.Item);
        else table.rows.delete(MemTable.key(r.DeleteRequest.Key.PK, r.DeleteRequest.Key.SK));
      }
    }
    return {};
  });
  ddb.on(TransactWriteCommand).callsFake((input: any) => {
    world.sent.push(input);
    const fault = world.faults.shift();
    if (fault === 'before') {
      throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' });
    }
    rulesTransact(table, withContains(table, input.TransactItems));
    world.commits += 1;
    if (fault === 'after') {
      throw Object.assign(new Error('socket hang up'), { name: 'TimeoutError' });
    }
    return {};
  });

  // Clocks and injected clients.
  setRulesClock(() => world.clock.now);
  setReevaluatorClock(() => world.clock.now);
  setReevaluateDeps({ now: () => world.clock.now });
  setFanoutDeps({
    now: () => world.clock.now,
    sleep: () => Promise.resolve(),
    lambda: {
      send: (command: any) => {
        world.invoked.push(
          JSON.parse(Buffer.from(command.input.Payload).toString('utf8')) as FanoutEvent,
        );
        return Promise.resolve({});
      },
    },
  });

  // The platform chain of the routes.
  setDefaultProfileReader(() =>
    Promise.resolve({
      status: 'active',
      tokensValidAfter: '1970-01-01T00:00:00.000Z',
      consents: { terms: { seq: 999 }, privacy: { seq: 999 }, disc1: { seq: 999 } },
    }),
  );
  setDefaultRateLimitDeps(() => ({
    client: DocClient.from(new DynamoDBClient({ region: 'eu-west-1' })),
    tableName: 'main',
    subjectHash: (_k, raw) => `h-${raw}`,
  }));
  const ssm = mockClient(SSMClient);
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
  return world;
}

export function disposeTravelWorld(): void {
  setRulesClock(undefined);
  setReevaluatorClock();
  setReevaluateDeps();
  setFanoutDeps();
  resetRulesCaches();
}

// ---------------------------------------------------------------------------
// Seeds
// ---------------------------------------------------------------------------

export function seedUser(world: TravelWorld, sub: string, over: Row = {}): void {
  world.table.put({
    PK: `USER#${sub}`,
    SK: 'PROFILE',
    status: 'active',
    timeZone: 'Europe/Paris',
    language: 'en',
    ...over,
  });
}

export interface SeedTrip {
  sub?: string;
  tripId: string;
  petIds: string[];
  destination?: string;
  entryDate: string;
  entryTime?: string | null;
  returnDate?: string | null;
  entryZone?: string;
  entryAtUtc?: string;
}

const fieldsOfSeed = (s: SeedTrip, zone: string, at: string): TripFields => ({
  name: 'Trip',
  petIds: s.petIds,
  origin: 'FR',
  destination: s.destination ?? 'IE',
  directFromOrigin: true,
  entryDate: s.entryDate,
  entryTime: s.entryTime === undefined ? '10:00' : s.entryTime,
  entryZone: zone,
  entryAtUtc: at,
  returnDate: s.returnDate ?? null,
});

/** Stores a trip with its first result, its pet links and the counter, from an already computed core. */
export function putTrip(
  world: TravelWorld,
  s: SeedTrip,
  core: ResultCore,
  hash: string = computeResultHash(core),
  zone = 'Europe/Dublin',
  at: string = s.entryAtUtc ?? `${s.entryDate}T10:00:00Z`,
): Row {
  const sub = s.sub ?? OWNER;
  const nowIso = world.clock.now.toISOString();
  const fields = fieldsOfSeed(s, zone, at);
  const trip = buildTripItem({
    sub,
    tripId: s.tripId,
    fields,
    latest: latestOf(core, hash, nowIso),
    requestHash: `h-${s.tripId}`,
    now: world.clock.now,
  });
  world.table.put(trip);
  world.table.put(
    buildResultItem({
      sub,
      tripId: s.tripId,
      evaluatedAt: nowIso,
      trigger: 'create',
      core,
      resultHash: hash,
    }),
  );
  const lastDay = fields.returnDate ?? fields.entryDate;
  for (const petId of s.petIds) {
    world.table.put(buildLinkItem(sub, petId, lastDay, s.tripId, nowIso));
  }
  const counters = world.table.get(`USER#${sub}`, 'COUNTERS') ?? {
    PK: `USER#${sub}`,
    SK: 'COUNTERS',
    tripCount: 0,
  };
  counters.tripCount = Number(counters.tripCount ?? 0) + 1;
  world.table.put(counters);
  return trip;
}

/** Stores a trip evaluated by the REAL engine over the fake pets and the published rules. */
export async function seedEvaluatedTrip(world: TravelWorld, s: SeedTrip): Promise<Row> {
  const sub = s.sub ?? OWNER;
  const out = await evaluateTrip({
    sub,
    petIds: s.petIds,
    profileZone: 'Europe/Paris',
    trip: {
      origin: 'FR',
      destination: s.destination ?? 'IE',
      entryDate: s.entryDate,
      entryTime: s.entryTime === undefined ? '10:00' : s.entryTime,
      returnDate: s.returnDate ?? null,
    },
  });
  if (out.status !== 'ok') throw new Error(`seed evaluation: ${out.status}`);
  const ev = out.evaluation;
  return putTrip(world, s, ev.core, ev.resultHash, ev.entryPoint.zone, ev.entryPoint.at);
}

// ---------------------------------------------------------------------------
// Reads of the table
// ---------------------------------------------------------------------------

export const rowsWith = (world: TravelWorld, pk: string, skPrefix: string): Row[] =>
  [...world.table.rows.values()].filter((r) => r.PK === pk && String(r.SK).startsWith(skPrefix));
export const notifications = (world: TravelWorld, sub = OWNER): Row[] =>
  rowsWith(world, `USER#${sub}`, 'NOTIF#').filter((r) => r.type === 'trip_result_changed');
export const emailEntries = (world: TravelWorld, sub = OWNER): Row[] =>
  rowsWith(world, `USER#${sub}`, 'NE#TRIPCHG#');
export const resultsOf = (world: TravelWorld, tripId: string, sub = OWNER): Row[] =>
  rowsWith(world, `USER#${sub}`, `TRIP#${tripId}#RES#`);
export const tripOf = (world: TravelWorld, tripId: string, sub = OWNER): Row | undefined =>
  world.table.get(`USER#${sub}`, `TRIP#${tripId}`);
export const unread = (world: TravelWorld, sub = OWNER): number =>
  Number(world.table.get(`USER#${sub}`, 'COUNTERS')?.unreadNotifications ?? 0);

/** Takes (and clears) the fan-out self-invocations captured so far. */
export const drain = (world: TravelWorld): FanoutEvent[] => world.invoked.splice(0);

// ---------------------------------------------------------------------------
// Stream records
// ---------------------------------------------------------------------------

let seq = 0;
export function record(
  eventName: 'INSERT' | 'MODIFY' | 'REMOVE',
  oldImage: Row | undefined,
  newImage: Row | undefined,
  opts: { ttl?: boolean } = {},
): DynamoDBRecord {
  seq += 1;
  const sequence = String(1_000_000 + seq);
  const wire = (img: Row | undefined) =>
    img === undefined ? undefined : (marshall(img, { removeUndefinedValues: true }) as any);
  return {
    eventID: `e${sequence}`,
    eventName,
    ...(opts.ttl === true
      ? { userIdentity: { type: 'Service', principalId: 'dynamodb.amazonaws.com' } }
      : {}),
    dynamodb: {
      SequenceNumber: sequence,
      ...(oldImage === undefined ? {} : { OldImage: wire(oldImage) }),
      ...(newImage === undefined ? {} : { NewImage: wire(newImage) }),
    },
  };
}
export const batch = (...records: DynamoDBRecord[]): DynamoDBStreamEvent => ({
  Records: records,
});

// ---------------------------------------------------------------------------
// The routes of api-travel through the platform chain
// ---------------------------------------------------------------------------

export interface Reply {
  statusCode: number;
  headers: Record<string, any>;
  body: any;
}

export async function call(
  method: string,
  path: string,
  opts: {
    sub?: string;
    body?: unknown;
    headers?: Record<string, string>;
    query?: Record<string, string>;
  } = {},
): Promise<Reply> {
  const res = asStructured(
    await (travelHandler as any)(
      jwtEvent({
        method,
        path,
        headers: opts.headers ?? {},
        pathParameters: { tripId: path.split('/')[3] ?? '' },
        ...(opts.query !== undefined && { queryStringParameters: opts.query }),
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
        claims: accessClaims({ sub: opts.sub ?? OWNER, 'cognito:groups': '[]' }),
      }),
      lambdaContext(),
    ),
  );
  const raw = typeof res.body === 'string' ? res.body : '';
  return {
    statusCode: Number(res.statusCode),
    headers: (res.headers ?? {}) as Record<string, any>,
    body: raw === '' ? undefined : JSON.parse(raw),
  };
}

export { keys };
