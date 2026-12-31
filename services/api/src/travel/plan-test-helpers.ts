/* eslint-disable @typescript-eslint/explicit-module-boundary-types, @typescript-eslint/no-unnecessary-type-assertion -- test fixtures, inferred return types */
// Fixtures of the trip plan route tests (not a test file): a small in-memory view of the table behind the mocked
// DocumentClient (trip, results, pets, profile, LSI1 listing, transactions recorded), evaluation outcomes and the request
// helper that goes through the real platform chain (JWT claims, session guard, validation, rate limit).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { mockClient, type AwsClientStub } from 'aws-sdk-client-mock';
import { expect, vi } from 'vitest';
import enRulesTravel from '@truffe-pet-health/shared/i18n/en/rules-travel.json';
import enTravel from '@truffe-pet-health/shared/i18n/en/travel.json';
import frRulesTravel from '@truffe-pet-health/shared/i18n/fr/rules-travel.json';
import frTravel from '@truffe-pet-health/shared/i18n/fr/travel.json';
import { setTransactSleep } from '../pets/common.ts';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import { resetDocClient } from '../platform/ddb.ts';
import {
  asStructured,
  jwtEvent,
  lambdaContext,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { setRulesClock } from '../rules/common.ts';
import type { ResultCore } from './hash.ts';

export type Item = Record<string, unknown>;

export const SUB = '5f0c9a2e-6c1b-4d3e-9f7a-2b1c3d4e5f60';
export const OTHER_SUB = '0b5e7c2d-9a1f-0c3e-c4d5-6e7f8a9b0c1d';
export const TRIP = '01JDZ2B3C4D5E6F7G8H9J0K1M2';
export const TRIP2 = '01JDZ2B3C4D5E6F7G8H9J0K1M3';
export const REX = '01JDX5K8Q2N3V4W5X6Y7Z8A9BC';
export const MIA = '01JDX5K8Q2N3V4W5X6Y7Z8A9BD';
export const KEY = 'key-0123456789abcdef';
/** 11:00 in Paris, 2026-12-10. */
export const NOW = new Date('2026-12-10T10:00:00.000Z');
export const HASH_A = 'a'.repeat(64);
export const HASH_B = 'b'.repeat(64);

export const idem = (key = KEY): Record<string, string> => ({ 'idempotency-key': key });
export const ifMatch = (v: number): Record<string, string> => ({ 'if-match': `"v${v}"` });

export interface World {
  trips: Item[];
  results: Item[];
  pets: Map<string, Item>;
  profile: Item;
  /** Every `TransactWriteItems` input sent, in order. */
  txs: TransactWriteCommandInput[];
  /** Errors thrown by the next transactions (consumed in order); a `null` lets one pass. */
  txErrors: (Error | null)[];
  rateCount: number;
}

export const world: World = {
  trips: [],
  results: [],
  pets: new Map(),
  profile: {},
  txs: [],
  txErrors: [],
  rateCount: 1,
};

export const petItem = (petId: string, over: Item = {}): Item => ({
  PK: `PET#${petId}`,
  SK: 'META',
  ownerId: SUB,
  status: 'active',
  name: 'Rex',
  species: 'dog',
  ...over,
});

export function resetWorld(): void {
  world.trips = [];
  world.results = [];
  world.pets = new Map([[REX, petItem(REX)]]);
  world.profile = { PK: `USER#${SUB}`, SK: 'PROFILE', timeZone: 'Europe/Paris', language: 'en' };
  world.txs = [];
  world.txErrors = [];
  world.rateCount = 1;
}

/** A stored trip (Ireland, 2026-12-30, one pet), version 3. */
export const tripItem = (over: Item = {}): Item => {
  const id = (over.tripId as string | undefined) ?? TRIP;
  const lastDay = (over.lastDay ?? over.returnDate ?? over.entryDate ?? '2026-12-30') as string;
  const entryAtUtc = (over.entryAtUtc as string | undefined) ?? '2026-12-30T10:00:00Z';
  return {
    PK: `USER#${SUB}`,
    SK: `TRIP#${id}`,
    entityType: 'TravelPlan',
    LSI1SK: `TRIP#${lastDay}#${id}`,
    GSI2PK: `TRIPMONTH#${lastDay.slice(0, 7)}`,
    GSI2SK: `${entryAtUtc}#${SUB}#${id}`,
    ownerId: SUB,
    tripId: id,
    name: 'Irlande',
    petIds: [REX],
    origin: 'FR',
    destination: 'IE',
    directFromOrigin: true,
    entryDate: '2026-12-30',
    entryTime: '10:00',
    entryZone: 'Europe/Dublin',
    entryAtUtc,
    returnDate: null,
    lastDay,
    latest: {
      evaluatedAt: '2026-12-09T08:00:00.000Z',
      overall: 'action_needed',
      reason: null,
      rulesPack: null,
      rulesVersion: null,
      selection: null,
      stale: false,
      resultHash: HASH_A,
      petOverall: { [REX]: 'action_needed' },
    },
    requestHash: 'stored-hash',
    createdAt: '2026-12-09T08:00:00.000Z',
    updatedAt: '2026-12-09T08:00:00.000Z',
    version: 3,
    ...over,
  };
};

export const CORE: ResultCore = {
  engineVersion: '1.1.0',
  rules: null,
  overall: 'action_needed',
  reason: null,
  entry: null,
  tripItems: [],
  pets: [{ petId: REX, overall: 'action_needed', items: [] }],
  nationalNoteIds: [],
};

export const resultItem = (evaluatedAt: string, hash = HASH_A, tripId = TRIP): Item => ({
  PK: `USER#${SUB}`,
  SK: `TRIP#${tripId}#RES#${evaluatedAt}`,
  entityType: 'CheckResult',
  ownerId: SUB,
  tripId,
  evaluatedAt,
  trigger: 'create',
  engineVersion: '1.1.0',
  rules: null,
  overall: 'action_needed',
  reason: null,
  entry: null,
  tripItems: [],
  pets: CORE.pets,
  nationalNoteIds: [],
  resultHash: hash,
});

/** `evaluateTrip` outcome `ok` (the mocked function returns it). */
export const okEvaluation = (over: { resultHash?: string; zone?: string; at?: string } = {}) => ({
  status: 'ok' as const,
  evaluation: {
    core: CORE,
    resultHash: over.resultHash ?? HASH_A,
    entryPoint: {
      zone: over.zone ?? 'Europe/Dublin',
      at: over.at ?? '2026-12-30T10:00:00Z',
      localDate: '2026-12-30',
      time: '10:00',
      ambiguous: false,
    },
    today: '2026-12-10',
    content: null,
    pets: [{ petId: REX, name: 'Rex', species: 'dog', status: 'active' as const }],
    versionId: null,
  },
});

const between = (v: string, from: string, to: string): boolean => v >= from && v <= to;

/** Installs the fake table. */
export function installWorld(ddb: AwsClientStub<DynamoDBDocumentClient>): void {
  ddb.on(GetCommand).callsFake((input: { Key: { PK: string; SK: string } }) => {
    const { PK, SK } = input.Key;
    if (SK === 'PROFILE') return { Item: world.profile };
    return { Item: world.trips.find((t) => t.PK === PK && t.SK === SK) };
  });
  ddb
    .on(BatchGetCommand)
    .callsFake(
      (input: { RequestItems: Record<string, { Keys: { PK: string; SK: string }[] }> }) => {
        const [table, req] = Object.entries(input.RequestItems)[0]!;
        const found = req.Keys.flatMap((k) => {
          if (k.SK === 'META') {
            const meta = world.pets.get(k.PK.replace('PET#', ''));
            return meta === undefined ? [] : [meta];
          }
          return [];
        });
        return { Responses: { [table]: found } };
      },
    );
  ddb
    .on(QueryCommand)
    .callsFake(
      (input: {
        IndexName?: string;
        ExpressionAttributeValues: Record<string, string>;
        ScanIndexForward?: boolean;
        Limit?: number;
        ExclusiveStartKey?: { LSI1SK?: string };
      }) => {
        const v = input.ExpressionAttributeValues;
        if (input.IndexName === 'LSI1') {
          const rows = world.trips
            .filter((t) => t.PK === v[':pk'] && between(String(t.LSI1SK), v[':from']!, v[':to']!))
            .sort((a, b) => String(a.LSI1SK).localeCompare(String(b.LSI1SK)));
          if (input.ScanIndexForward === false) rows.reverse();
          const start = input.ExclusiveStartKey?.LSI1SK;
          const from = start === undefined ? 0 : rows.findIndex((r) => r.LSI1SK === start) + 1;
          const limit = input.Limit ?? 1000;
          const slice = rows.slice(from, from + limit);
          const last = slice.at(-1);
          return {
            Items: slice,
            ...(from + limit < rows.length && last !== undefined
              ? { LastEvaluatedKey: { PK: last.PK, SK: last.SK, LSI1SK: last.LSI1SK } }
              : {}),
          };
        }
        const rows = world.results
          .filter((r) => {
            if (r.PK !== v[':pk']) return false;
            const sk = String(r.SK);
            return v[':prefix'] !== undefined
              ? sk.startsWith(v[':prefix'])
              : between(sk, v[':from']!, v[':to']!);
          })
          .sort((a, b) => String(b.SK).localeCompare(String(a.SK)));
        return { Items: rows.slice(0, input.Limit ?? 1000) };
      },
    );
  ddb.on(TransactWriteCommand).callsFake((input: TransactWriteCommandInput) => {
    world.txs.push(input);
    const err = world.txErrors.shift();
    if (err) throw err;
    return {};
  });
  ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: world.rateCount } }));
  ddb.on(BatchWriteCommand).resolves({});
}

/** Environment of a plan route test: env, clock, session guard, rate-limit deps, SSM cursor key. */
export function setupPlanTest(ddb: AwsClientStub<DynamoDBDocumentClient>): void {
  ddb.reset();
  resetDocClient();
  clearSessionCache();
  resetWorld();
  installWorld(ddb);
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.APP_ENV = 'dev';
  setRulesClock(() => NOW);
  setTransactSleep(() => Promise.resolve());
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
  const ssm = mockClient(SSMClient);
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
}

/**
 * NFR-014 / CL-29: every line the Powertools logger receives (all levels, JSON), to assert that no trip name, pet name or
 * rule text is logged. Call `restore()` (or `vi.restoreAllMocks()`, as `teardownPlanTest` does).
 */
export async function captureLogs(): Promise<{
  lines: string[];
  text: () => string;
  expectClean: (...secrets: string[]) => void;
}> {
  const { logger } = await import('../platform/logger.ts');
  const lines: string[] = [];
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(
      (...a: unknown[]) => void lines.push(JSON.stringify(a)),
    );
  }
  const text = (): string => lines.join('\n');
  const expectClean = (...secrets: string[]): void => {
    expect(lines.length, 'something was logged').toBeGreaterThan(0);
    for (const secret of [...secrets, ...ruleSentences()]) {
      expect(text(), secret).not.toContain(secret);
    }
  };
  return { lines, text, expectClean };
}

/** Every rule sentence of the travel namespaces (EN and FR): the "rule text" that must never be logged. */
function ruleSentences(): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      if (node.length >= 20) out.push(node);
    } else if (node !== null && typeof node === 'object') {
      for (const v of Object.values(node)) walk(v);
    }
  };
  walk((enTravel as { item?: unknown }).item);
  walk((frTravel as { item?: unknown }).item);
  walk(enRulesTravel);
  walk(frRulesTravel);
  return out;
}

export const teardownPlanTest = (): void => {
  setRulesClock(undefined);
  vi.restoreAllMocks();
};

export interface CallOptions {
  headers?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string>;
  sub?: string;
}

/** A caller of one route through the real platform chain. */
export function callerOf(route: HttpRoute) {
  const handler = withPlatform(httpRouter([route]));
  return (path: string, opts: CallOptions = {}) =>
    handler(
      jwtEvent({
        method: route.method,
        path,
        headers: opts.headers ?? {},
        pathParameters: { tripId: path.split('/')[3] ?? '' },
        ...(opts.query !== undefined && { queryStringParameters: opts.query }),
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      }),
      lambdaContext(),
    ).then(asStructured);
}

export const BODY = {
  name: 'Irlande',
  petIds: [REX],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-30',
  entryTime: '10:00',
  returnDate: null,
};

/** The wire shape of `TransactItem` kinds, for assertions. */
export const txItems = (i = 0): Item[] => (world.txs[i]?.TransactItems ?? []) as unknown as Item[];
export const kindOf = (item: Item): string => Object.keys(item)[0]!;
