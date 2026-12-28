// Imports router [US-044] [US-046] [FR-123] [FR-126] [NFR-010] [NFR-011] [NFR-014]: the routes of `api-imports` are routed,
// authenticated, guarded and rate limited. Every registered route is an operation of the 007 contract.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { readFileSync } from 'node:fs';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  asStructured,
  bodyOf,
  lambdaContext,
  publicEvent,
} from '../platform/middleware/fixtures.test-helpers.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  IMPORT_CONFIRM_RATE_LIMIT,
  IMPORT_CREATE_IP_RATE_LIMIT,
  IMPORT_CREATE_SUB_RATE_LIMIT,
  IMPORT_WRITE_RATE_LIMIT,
  handler,
  registerImportRoutes,
  routes,
} from './handler.ts';
import {
  IMPORT,
  makeCall,
  metaItem,
  petMeta,
  profile,
  serve,
  setupRouterTest,
  teardownRouterTest,
  fileItem,
} from './routes/test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler as never);

/** `METHOD /v1/path` of every operation of the 007 contract. */
const contractRoutes = (): string[] => {
  const text = readFileSync(
    new URL('../../../../specs/007-ai-import-review/contracts/openapi.yaml', import.meta.url),
    'utf8',
  );
  const out: string[] = [];
  let path = '';
  for (const line of text.split(/\r?\n/)) {
    const p = /^ {2}(\/\S+):\s*$/.exec(line);
    if (p?.[1] !== undefined) path = `/v1${p[1]}`;
    const m = /^ {4}(get|post|put|delete|patch):\s*$/.exec(line);
    if (m?.[1] !== undefined && path.startsWith('/v1/imports'))
      out.push(`${m[1].toUpperCase()} ${path}`);
  }
  return out.sort();
};

const T018_ROUTES = [
  'GET /v1/imports',
  'POST /v1/imports',
  'GET /v1/imports/{importId}',
  'PATCH /v1/imports/{importId}',
  'DELETE /v1/imports/{importId}',
  'POST /v1/imports/{importId}/submit',
  'POST /v1/imports/{importId}/retry',
  'GET /v1/imports/{importId}/files/{fileId}/pages',
];

/** 008 route, in `specs/008-ai-governance-feedback/contracts/openapi.yaml` (not in the 007 contract). */
const ALLOWANCE_ROUTE = 'GET /v1/me/import-allowance';

const T019_ROUTES = [
  'GET /v1/imports/{importId}/review',
  'PATCH /v1/imports/{importId}/proposals/{proposalId}',
  'POST /v1/imports/{importId}/accept-remaining',
  'POST /v1/imports/{importId}/confirm',
];

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  serve(ddb, [profile(), petMeta(), metaItem(), fileItem()]);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('imports router: contract', () => {
  it('[NFR-010] the contract has 14 operations and every registered route is one of them (no duplicate)', () => {
    const contract = contractRoutes();
    expect(contract).toHaveLength(14);
    const table = routes.map(({ method, path }) => `${method} ${path}`);
    expect(new Set(table).size).toBe(table.length);
    for (const r of table.filter((t) => t !== ALLOWANCE_ROUTE)) expect(contract).toContain(r);
  });

  it('[FR-123] [FR-126] [FR-133] [FR-145] the eight lifecycle routes of T018 are registered', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`);
    for (const r of T018_ROUTES) expect(table).toContain(r);
  });

  it('[FR-136] [FR-138] [FR-139] [FR-142] the four review and confirm routes of T019 are registered, so with T018 and the allowance read all 15 are', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`);
    for (const r of T019_ROUTES) expect(table).toContain(r);
    expect(table).toHaveLength(15);
  });

  it('[FR-148] [US-050] the 008 allowance read is registered (contract: specs/008 openapi), 14 + 1 routes', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`);
    expect(table).toContain(ALLOWANCE_ROUTE);
  });

  it('[NFR-011] the scopes are create 20/h per account and 40/h per IP, writes 900/h, confirm 30/h', () => {
    expect(IMPORT_CREATE_SUB_RATE_LIMIT).toMatchObject({
      scope: 'imports-create-sub',
      key: 'sub',
      limit: 20,
      windowSec: 3600,
    });
    expect(IMPORT_CREATE_IP_RATE_LIMIT).toMatchObject({
      scope: 'imports-create-ip',
      key: 'ip',
      limit: 40,
      windowSec: 3600,
    });
    expect(IMPORT_WRITE_RATE_LIMIT).toMatchObject({
      scope: 'imports-write-sub',
      key: 'sub',
      limit: 900,
      windowSec: 3600,
    });
    expect(IMPORT_CONFIRM_RATE_LIMIT).toMatchObject({
      scope: 'imports-confirm-sub',
      key: 'sub',
      limit: 30,
      windowSec: 3600,
    });
  });

  it('[NFR-029] registerImportRoutes is an explicit, repeatable registration with the marker', () => {
    expect(registerImportRoutes()).toBe('imports.routes-registered');
    expect(registerImportRoutes()).toBe('imports.routes-registered');
  });
});

describe('imports router: guards', () => {
  it('[NFR-010] a request without the JWT authorizer context is 401', async () => {
    const res = asStructured(
      await handler(
        publicEvent({ method: 'GET', path: '/v1/imports' }) as never,
        lambdaContext() as never,
      ),
    );
    expect(res.statusCode).toBe(401);
  });

  it('[NFR-010] an unknown path is 404 and a known path with another method is 405', async () => {
    expect((await call('GET', '/v1/nothing')).statusCode).toBe(404);
    expect((await call('PUT', `/v1/imports/${IMPORT}`)).statusCode).toBe(405);
  });

  it('[FR-029] a caller with pending terms acceptance is refused by the session guard (409 TERMS_ACCEPTANCE_REQUIRED)', async () => {
    clearSessionCache();
    setDefaultProfileReader(() =>
      Promise.resolve({
        status: 'active',
        tokensValidAfter: '1970-01-01T00:00:00.000Z',
        consents: { terms: { seq: 0 }, privacy: { seq: 0 }, disc1: { seq: 0 } },
      }),
    );
    const res = await call('GET', '/v1/imports');
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).code).toBe('TERMS_ACCEPTANCE_REQUIRED');
  });

  it('[NFR-014] every response is JSON and never cached', async () => {
    const res = await call('GET', `/v1/imports/${IMPORT}`);
    expect(res.headers).toMatchObject({
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
  });
});
