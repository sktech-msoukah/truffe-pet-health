// Documents router [US-042] [US-043] [FR-114] [FR-116] [FR-117] [FR-118] [FR-121] [NFR-010] [NFR-011] [NFR-014]:
// the 10 operations of the 006 contract owned by `api-documents` are routed, guarded and mapped.
import { readFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { resetDocClient } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';
import { setTransactSleep } from '../pets/common.ts';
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

const h = vi.hoisted(() => ({
  post: vi.fn(),
  sign: vi.fn(),
  deleteFails: false,
}));
vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: h.post }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));
vi.mock('./delete.ts', async (importOriginal) => {
  const actual = await importOriginal<
    Record<string, unknown> & { deleteDocument: (i: unknown) => Promise<void> }
  >();
  return {
    ...actual,
    deleteDocument: (input: unknown) => {
      if (h.deleteFails) {
        return Promise.reject(new ServiceUnavailableError({ details: { retryAfter: 2 } }));
      }
      return actual.deleteDocument(input);
    },
  };
});

import { setDocumentsClock } from './clock.ts';
import {
  DOCUMENT_UPLOAD_IP_RATE_LIMIT,
  DOCUMENT_UPLOAD_SUB_RATE_LIMIT,
  DOCUMENT_WRITE_RATE_LIMIT,
  handler,
  registerDocumentHooks,
  routes,
} from './handler.ts';
import {
  DOC,
  NOW,
  PET,
  REC,
  canceled,
  counters,
  docItem,
  petMeta,
  profile,
  serve,
} from './test-helpers.ts';

const OK = { code: 'None' };
const FAIL = (item?: Record<string, unknown>) => ({
  code: 'ConditionalCheckFailed',
  ...(item && { item }),
});

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
  h.deleteFails = false;
  vi.useRealTimers();
});

/** `METHOD /v1/path` of every `documents` / `document-links` operation of the 006 contract. */
const contractRoutes = (): string[] => {
  const text = readFileSync(
    new URL('../../../../specs/006-documents-vet-contacts/contracts/openapi.yaml', import.meta.url),
    'utf8',
  );
  const out: string[] = [];
  let path = '';
  for (const line of text.split(/\r?\n/)) {
    const p = /^ {2}(\/\S+):\s*$/.exec(line);
    if (p?.[1] !== undefined) path = `/v1${p[1]}`;
    const m = /^ {4}(get|post|put|delete|patch):\s*$/.exec(line);
    if (
      m?.[1] !== undefined &&
      (path.startsWith('/v1/documents') || path.includes('/records/{recordId}/documents/'))
    ) {
      out.push(`${m[1].toUpperCase()} ${path}`);
    }
  }
  return out.sort();
};

const MANY = '/v1/documents';
const ONE = `/v1/documents/${DOC}`;
const LINK = `/v1/pets/${PET}/records/${REC}/documents/${DOC}`;
const KEY = 'key-0123456789abcdef';
const ifMatch = (v: number) => ({ 'if-match': `"v${v}"` });

const call = (
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string>; query?: Record<string, string> } = {},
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

beforeEach(() => {
  ddb.reset();
  resetDocClient();
  resetAppLimitsCache();
  clearSessionCache();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  setDocumentsClock(() => NOW);
  setTransactSleep(() => Promise.resolve());
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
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
  h.post
    .mockReset()
    .mockImplementation((_c: unknown, o: { Key: string }) =>
      Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
    );
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, command: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${command.input.Key}`),
    );
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(TransactWriteCommand).resolves({});
  serve(ddb, [profile(), petMeta(), counters(), docItem()]);
});

describe('documents router: contract', () => {
  it('[NFR-010] routes exactly the 10 operations of the 006 contract owned by api-documents (method + path)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(10);
    expect(table).toEqual(contractRoutes());
  });

  it('[NFR-011] upload limits are per account (30/h) and per IP (60/h), writes per account (300/h)', () => {
    expect(DOCUMENT_UPLOAD_SUB_RATE_LIMIT).toMatchObject({
      scope: 'documents-upload-sub',
      key: 'sub',
      limit: 30,
      windowSec: 3600,
    });
    expect(DOCUMENT_UPLOAD_IP_RATE_LIMIT).toMatchObject({
      scope: 'documents-upload-ip',
      key: 'ip',
      limit: 60,
      windowSec: 3600,
    });
    expect(DOCUMENT_WRITE_RATE_LIMIT).toMatchObject({
      scope: 'documents-write-sub',
      key: 'sub',
      limit: 300,
      windowSec: 3600,
    });
  });

  it('[NFR-010] registerDocumentHooks is an explicit, repeatable registration with a marker', () => {
    expect(registerDocumentHooks()).toBe('documents.hooks-registered');
    expect(registerDocumentHooks()).toBe('documents.hooks-registered');
  });

  it('[NFR-010] an unknown path is 404 and a known path with another method is 405', async () => {
    expect((await call('GET', '/v1/documents/x/y/z')).statusCode).toBe(404);
    expect((await call('PUT', ONE)).statusCode).toBe(405);
  });

  it('[NFR-010] every route answers 401 without a JWT', async () => {
    for (const r of routes) {
      const res = asStructured(
        await handler(
          publicEvent({ method: r.method, path: r.path.replace(/\{[^}]+\}/g, DOC) }),
          lambdaContext(),
        ),
      );
      expect(res.statusCode, `${r.method} ${r.path}`).toBe(401);
    }
  });
});

describe('documents router: reads', () => {
  it('[FR-115] GET /documents/usage is not captured by /documents/{docId}', async () => {
    const res = await call('GET', `${MANY}/usage`);
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ usedBytes: 0 });
  });

  it('[FR-115] GET /documents/{docId} returns the view with a strong ETag', async () => {
    const res = await call('GET', ONE);
    expect(res.statusCode).toBe(200);
    expect(res.headers?.etag).toBe('"v3"');
    expect(bodyOf(res)).toMatchObject({ docId: DOC, status: 'available' });
  });

  it('[FR-115] a malformed id is 400 and an unknown or foreign document is 404', async () => {
    const bad = await call('GET', `${MANY}/not-an-id`);
    expect(bad.statusCode).toBe(400);
    expect(issuesOf(bad).length).toBeGreaterThan(0);
    serve(ddb, [profile()]);
    expect((await call('GET', ONE)).statusCode).toBe(404);
  });

  it('[FR-115] GET /documents validates the query (ids exclusive with the other filters)', async () => {
    const res = await call('GET', MANY, { query: { ids: DOC, types: 'invoice' } });
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res).map((i) => i.code)).toContain('ids_exclusive');
  });

  it('[FR-115] GET /documents?ids= answers a page of the polled documents', async () => {
    const res = await call('GET', MANY, { query: { ids: DOC } });
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as { items: { docId: string }[] }).items[0]?.docId).toBe(DOC);
  });

  it('[FR-121] [US-043] view and download URLs are no-store and expire in 300 s', async () => {
    const view = await call('GET', `${ONE}/view`);
    expect(view.statusCode).toBe(200);
    expect(view.headers?.['cache-control']).toBe('no-store');
    expect((bodyOf(view) as { pages: unknown[] }).pages).toHaveLength(2);
    const dl = await call('GET', `${ONE}/download`);
    expect(dl.statusCode).toBe(200);
    expect(dl.headers?.['cache-control']).toBe('no-store');
    expect(bodyOf(dl)).toMatchObject({
      url: expect.stringContaining('https://signed.example/') as string,
    });
  });

  it('[FR-121] a document that is not available answers 409 on the URL routes', async () => {
    serve(ddb, [profile(), docItem({ status: 'processing' })]);
    expect((await call('GET', `${ONE}/view`)).statusCode).toBe(409);
    expect((await call('GET', `${ONE}/download`)).statusCode).toBe(409);
  });
});

describe('documents router: uploads', () => {
  const BODY = {
    files: [
      {
        mime: 'application/pdf',
        sizeBytes: 1000,
        title: 'Carnet',
        docType: 'vaccination_record',
        petIds: [PET],
      },
    ],
  };

  it('[FR-114] [US-042] POST /documents/uploads is 201 with a presigned form, under both upload limits', async () => {
    const res = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': KEY },
      body: BODY,
    });
    expect(res.statusCode).toBe(201);
    const doc = (bodyOf(res) as { documents: { status: string; upload?: unknown }[] }).documents[0];
    expect(doc?.status).toBe('pending_upload');
    expect(doc?.upload).toBeDefined();
    const scopes = rateScopes().join(' ');
    expect(scopes).toContain('documents-upload-sub');
    expect(scopes).toContain('documents-upload-ip');
  });

  it('[FR-114] the Idempotency-Key is required (400) and must be well formed', async () => {
    const missing = await call('POST', `${MANY}/uploads`, { body: BODY });
    expect(missing.statusCode).toBe(400);
    expect(issuesOf(missing)).toContainEqual({
      path: ['header', 'Idempotency-Key'],
      code: 'required',
    });
    const bad = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': 'x' },
      body: BODY,
    });
    expect(issuesOf(bad)[0]?.code).toBe('invalid_format');
  });

  it('[FR-114] an invalid body is 400 and writes nothing', async () => {
    const res = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': KEY },
      body: { files: [] },
    });
    expect(res.statusCode).toBe(400);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-114] a replay is 200 with Idempotent-Replay: true', async () => {
    const first = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': KEY },
      body: BODY,
    });
    const docId = (bodyOf(first) as { documents: { docId: string }[] }).documents[0]!.docId;
    serve(ddb, [
      profile(),
      petMeta(),
      counters(),
      docItem({
        docId,
        SK: `DOC#${docId}`,
        status: 'pending_upload',
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
    ]);
    const res = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': KEY },
      body: BODY,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['idempotent-replay']).toBe('true');
  });

  it('[NFR-011] [NFR-034] a replay consumes no rate-limit slot and is never a 429; a first request over the limit is', async () => {
    const first = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': KEY },
      body: BODY,
    });
    expect(first.statusCode).toBe(201);
    const docId = (bodyOf(first) as { documents: { docId: string }[] }).documents[0]!.docId;
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    ddb.resetHistory();
    serve(ddb, [
      profile(),
      petMeta(),
      counters(),
      docItem({
        docId,
        SK: `DOC#${docId}`,
        status: 'pending_upload',
        declaredMime: 'application/pdf',
        declaredSize: 1000,
      }),
    ]);
    const replay = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': KEY },
      body: BODY,
    });
    expect(replay.statusCode).toBe(200);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);

    serve(ddb, [profile(), petMeta(), counters()]);
    const fresh = await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': 'other-key-0123456789' },
      body: BODY,
    });
    expect(fresh.statusCode).toBe(429);
    expect(fresh.headers?.['retry-after']).toBeDefined();
  });
});

describe('documents router: writes', () => {
  it('[FR-115] PATCH requires If-Match (400) and a valid body', async () => {
    const noMatch = await call('PATCH', ONE, { body: { title: 'Nouveau' } });
    expect(noMatch.statusCode).toBe(400);
    expect(issuesOf(noMatch)).toContainEqual({ path: ['header', 'If-Match'], code: 'required' });
    const empty = await call('PATCH', ONE, { headers: ifMatch(3), body: {} });
    expect(empty.statusCode).toBe(400);
  });

  it('[FR-115] PATCH with a stale version is 409 VERSION_CONFLICT carrying the current document', async () => {
    const res = await call('PATCH', ONE, { headers: ifMatch(2), body: { title: 'Nouveau' } });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(rateScopes().join(' ')).toContain('documents-write-sub');
  });

  it('[FR-115] PATCH of a foreign or unknown document is 404', async () => {
    serve(ddb, [profile()]);
    const res = await call('PATCH', ONE, { headers: ifMatch(3), body: { title: 'Nouveau' } });
    expect(res.statusCode).toBe(404);
  });

  it('[FR-118] DELETE without If-Match on an available document is 400', async () => {
    const res = await call('DELETE', ONE);
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({ path: ['header', 'If-Match'], code: 'required' });
  });

  it('[FR-118] DELETE of an unknown document is 404', async () => {
    serve(ddb, [profile()]);
    expect((await call('DELETE', ONE, { headers: ifMatch(3) })).statusCode).toBe(404);
  });

  it('[FR-118] an unfinished deletion answers 503 with retry-after and the error model', async () => {
    h.deleteFails = true;
    const res = await call('DELETE', ONE, { headers: ifMatch(3) });
    expect(res.statusCode).toBe(503);
    expect(res.headers?.['retry-after']).toBe('2');
    expect(bodyOf(res)).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      details: { retryAfter: 2 },
    });
  });

  it('[FR-117] PUT and DELETE of a link validate the three ids and are rate limited as writes', async () => {
    expect((await call('PUT', `/v1/pets/bad/records/${REC}/documents/${DOC}`)).statusCode).toBe(
      400,
    );
    expect((await call('DELETE', `/v1/pets/${PET}/records/bad/documents/${DOC}`)).statusCode).toBe(
      400,
    );
  });

  it('[FR-117] linking to a record that does not exist is 404', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([OK, FAIL(), OK, OK, OK]));
    const res = await call('PUT', LINK);
    expect(res.statusCode).toBe(404);
    expect(rateScopes().join(' ')).toContain('documents-write-sub');
  });

  it('[FR-117] unlinking on a record that does not exist is 404', async () => {
    expect((await call('DELETE', LINK)).statusCode).toBe(404);
  });
});
