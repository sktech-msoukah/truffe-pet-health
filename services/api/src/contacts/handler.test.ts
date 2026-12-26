// Contacts router [US-058] [FR-174] [NFR-010] [NFR-011] [NFR-014]: the 6 operations of the 006 contract owned by
// `api-contacts` are routed, guarded and mapped.
import { readFileSync } from 'node:fs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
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
import { CONTACT_WRITE_RATE_LIMIT, handler, registerContactHooks, routes } from './handler.ts';
import {
  CONTACT_ID,
  FAILED,
  KEY,
  NOW,
  OK,
  OTHER_SUB,
  PET_A,
  cancelled,
  installDb,
  makeContact,
  makePet,
  newDb,
  type Db,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
});

/** `METHOD /v1/path` of every `contacts`-tagged operation of the 006 contract. */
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
      (path.startsWith('/v1/contacts') || path.endsWith('/primary-vet'))
    ) {
      out.push(`${m[1].toUpperCase()} ${path}`);
    }
  }
  return out.sort();
};

const MANY = '/v1/contacts';
const ONE = `/v1/contacts/${CONTACT_ID}`;
const PRIMARY = `/v1/pets/${PET_A}/primary-vet`;
const ifMatch = (v: number) => ({ 'if-match': `"v${v}"` });
const BODY = { clinicName: 'Clinique du Parc', phone: '04 78 00 00 00' };

const call = (
  method: string,
  path: string,
  opts: { body?: unknown; headers?: Record<string, string> } = {},
) =>
  handler(
    jwtEvent({
      method,
      path,
      headers: opts.headers ?? {},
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
  db = newDb();
  db.contacts = [makeContact()];
  installDb(ddb, db);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
});

describe('contacts router: contract', () => {
  it('[NFR-010] routes exactly the 6 operations of the 006 contract owned by api-contacts (method + path)', () => {
    const table = routes.map(({ method, path }) => `${method} ${path}`).sort();
    expect(table).toHaveLength(6);
    expect(table).toEqual(contractRoutes());
  });

  it('[NFR-011] writes share the contacts-write-sub limit (120 per hour, per account)', () => {
    expect(CONTACT_WRITE_RATE_LIMIT).toMatchObject({
      scope: 'contacts-write-sub',
      key: 'sub',
      limit: 120,
      windowSec: 3600,
    });
  });

  it('[NFR-010] registerContactHooks is an explicit, repeatable registration with a marker', () => {
    expect(registerContactHooks()).toBe('contacts.hooks-registered');
    expect(registerContactHooks()).toBe('contacts.hooks-registered');
  });

  it('[NFR-010] an unknown path is 404 and a known path with another method is 405, both no-store', async () => {
    const notFound = await call('GET', `${MANY}/x/unknown/deeper`);
    expect(notFound.statusCode).toBe(404);
    expect(notFound.headers['cache-control']).toBe('no-store');
    expect((await call('PUT', MANY)).statusCode).toBe(405);
  });

  it.each(
    routes.map(({ method, path }) => [method, path.replace(/\{\w+\}/g, CONTACT_ID)] as const),
  )(
    '[NFR-010] %s %s without an authorizer context is 401 and reads nothing',
    async (method, path) => {
      const res = await handler(publicEvent({ method, path }), lambdaContext()).then(asStructured);
      expect(res.statusCode).toBe(401);
      expect(ddb.calls()).toHaveLength(0);
    },
  );
});

describe('POST /v1/contacts', () => {
  it('[US-058] [FR-174] creates a contact: 201, ETag "v1", Location, json, write rate limit', async () => {
    db.contacts = [];
    const res = await call('POST', MANY, { body: BODY, headers: { 'idempotency-key': KEY } });
    expect(res.statusCode).toBe(201);
    expect(res.headers.etag).toBe('"v1"');
    expect(res.headers['content-type']).toBe('application/json');
    expect(res.headers.location).toBe(`/v1/contacts/${CONTACT_ID}`);
    expect(bodyOf(res)).toMatchObject({
      contactId: CONTACT_ID,
      clinicName: 'Clinique du Parc',
      phoneE164: '+33478000000',
      version: 1,
    });
    expect(rateScopes().some((pk) => pk.includes('contacts-write-sub'))).toBe(true);
  });

  it('[FR-174] the same Idempotency-Key again is 200 + Idempotent-Replay: true', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([{ ...FAILED, Item: makeContact() }, OK]));
    const res = await call('POST', MANY, { body: BODY, headers: { 'idempotency-key': KEY } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['idempotent-replay']).toBe('true');
    expect(res.headers.etag).toBe('"v1"');
  });

  it('[FR-174] a missing or malformed Idempotency-Key is 400 on the header', async () => {
    const missing = await call('POST', MANY, { body: BODY });
    expect(missing.statusCode).toBe(400);
    expect(issuesOf(missing)).toContainEqual({
      path: ['header', 'Idempotency-Key'],
      code: 'required',
    });
    const bad = await call('POST', MANY, { body: BODY, headers: { 'idempotency-key': 'x' } });
    expect(issuesOf(bad)).toContainEqual({
      path: ['header', 'Idempotency-Key'],
      code: 'invalid_format',
    });
  });

  it('[FR-175] an invalid body is 400 with issue codes and no echoed text', async () => {
    const res = await call('POST', MANY, {
      body: { phone: 'SECRET-PHONE' },
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res).map((i) => i.code)).toEqual(
      expect.arrayContaining(['invalid_phone', 'name_required']),
    );
    expect(JSON.stringify(bodyOf(res))).not.toContain('SECRET-PHONE');
  });

  it('[FR-174] a local number valid only in the home country (BE) is accepted (R-07)', async () => {
    db.contacts = [];
    db.profile = { ...db.profile, homeCountry: 'BE' };
    const res = await call('POST', MANY, {
      body: { vetName: 'Dr Janssens', phone: '2 123 45 67' },
      headers: { 'idempotency-key': KEY },
    });
    expect(res.statusCode).toBe(201);
    expect(bodyOf(res)).toMatchObject({ phoneE164: '+3221234567' });
  });

  it('[NFR-011] answers 429 with retry-after when the account exceeded contacts-write-sub', async () => {
    db.contacts = [];
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    const res = await call('POST', MANY, { body: BODY, headers: { 'idempotency-key': KEY } });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-174] [NFR-011] a replay of the key is 200 and consumes no rate-limit slot, even when the limit is exhausted', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    const res = await call('POST', MANY, { body: BODY, headers: { 'idempotency-key': KEY } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['idempotent-replay']).toBe('true');
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-174] the 101st contact is 409 LIMIT_REACHED', async () => {
    db.contacts = [];
    ddb.on(TransactWriteCommand).rejects(cancelled([OK, FAILED]));
    const res = await call('POST', MANY, { body: BODY, headers: { 'idempotency-key': KEY } });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'LIMIT_REACHED' });
  });
});

describe('GET routes', () => {
  it('[US-058] lists the contacts of the caller', async () => {
    const res = await call('GET', MANY);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect((bodyOf(res) as { items: unknown[] }).items).toHaveLength(1);
  });

  it('[FR-174] gets one contact with its ETag', async () => {
    const res = await call('GET', ONE);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v1"');
    expect(bodyOf(res)).toMatchObject({ contactId: CONTACT_ID });
  });

  it('[NFR-010] a contact of another owner or a missing one is 404', async () => {
    db.contacts = [];
    expect((await call('GET', ONE)).statusCode).toBe(404);
  });

  it('[NFR-010] a malformed contact id is 400', async () => {
    expect((await call('GET', '/v1/contacts/not-an-id')).statusCode).toBe(400);
  });
});

describe('PATCH /v1/contacts/{contactId}', () => {
  it('[FR-174] edits with If-Match: 200 and the new ETag', async () => {
    const res = await call('PATCH', ONE, { body: { emergency: true }, headers: ifMatch(1) });
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"v2"');
    expect(bodyOf(res)).toMatchObject({ emergency: true, version: 2 });
    expect(rateScopes().some((pk) => pk.includes('contacts-write-sub'))).toBe(true);
  });

  it('[FR-174] a stale If-Match is 409 VERSION_CONFLICT carrying the current contact', async () => {
    const res = await call('PATCH', ONE, { body: { emergency: true }, headers: ifMatch(9) });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 1 } },
    });
  });

  it('[FR-174] a missing If-Match is refused (428 or 400, never a write)', async () => {
    const res = await call('PATCH', ONE, { body: { emergency: true } });
    expect([400, 428]).toContain(res.statusCode);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-175] an empty patch is 400 no_changes', async () => {
    const res = await call('PATCH', ONE, { body: {}, headers: ifMatch(1) });
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res).map((i) => i.code)).toContain('no_changes');
  });

  it('[NFR-010] another owner contact is 404', async () => {
    db.contacts = [];
    const res = await call('PATCH', ONE, { body: { emergency: true }, headers: ifMatch(1) });
    expect(res.statusCode).toBe(404);
  });
});

describe('DELETE /v1/contacts/{contactId}', () => {
  it('[FR-174] deletes with If-Match: 204 and no body', async () => {
    const res = await call('DELETE', ONE, { headers: ifMatch(1) });
    expect(res.statusCode).toBe(204);
    expect(res.body ?? '').toBe('');
    expect(ddb.commandCalls(TransactWriteCommand).length).toBeGreaterThan(0);
  });

  it('[FR-174] a stale If-Match is 409 and nothing is deleted', async () => {
    const res = await call('DELETE', ONE, { headers: ifMatch(5) });
    expect(res.statusCode).toBe(409);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-010] a missing contact is 404', async () => {
    db.contacts = [];
    expect((await call('DELETE', ONE, { headers: ifMatch(1) })).statusCode).toBe(404);
  });

  it('[NFR-011] answers 429 when the account exceeded contacts-write-sub', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    expect((await call('DELETE', ONE, { headers: ifMatch(1) })).statusCode).toBe(429);
  });
});

describe('PUT /v1/pets/{petId}/primary-vet', () => {
  it('[FR-174] sets the primary vet: 200 with the contact id', async () => {
    const res = await call('PUT', PRIMARY, { body: { contactId: CONTACT_ID } });
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ petId: PET_A, primaryVetContactId: CONTACT_ID });
    expect(rateScopes().some((pk) => pk.includes('contacts-write-sub'))).toBe(true);
  });

  it('[FR-174] clears it with contactId null', async () => {
    db.pets[PET_A] = makePet(PET_A, { primaryVetContactId: CONTACT_ID });
    const res = await call('PUT', PRIMARY, { body: { contactId: null } });
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toEqual({ petId: PET_A });
  });

  it('[NFR-010] a pet of another owner is 404', async () => {
    db.pets[PET_A] = makePet(PET_A, { ownerId: OTHER_SUB });
    const res = await call('PUT', PRIMARY, { body: { contactId: null } });
    expect(res.statusCode).toBe(404);
  });

  it('[FR-174] an unknown contact is 404 with reason contact_not_found', async () => {
    ddb.on(TransactWriteCommand).rejects(cancelled([FAILED, OK]));
    const res = await call('PUT', PRIMARY, { body: { contactId: CONTACT_ID } });
    expect(res.statusCode).toBe(404);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'contact_not_found' } });
  });

  it('[FR-174] setting on an archived pet is 409 RESOURCE_READ_ONLY', async () => {
    db.pets[PET_A] = makePet(PET_A, { status: 'deceased' });
    const res = await call('PUT', PRIMARY, { body: { contactId: CONTACT_ID } });
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'RESOURCE_READ_ONLY' });
  });

  it('[FR-175] a malformed body is 400', async () => {
    expect((await call('PUT', PRIMARY, { body: { contactId: 'x' } })).statusCode).toBe(400);
    expect((await call('PUT', PRIMARY, { body: {} })).statusCode).toBe(400);
  });
});
