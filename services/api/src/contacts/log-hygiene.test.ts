// Log hygiene of `api-contacts` [NFR-010] [NFR-014] [FR-174]: no name, phone, email, address, website, note or token in
// any log line, whatever the outcome (success, validation failure, conflict, not found, rate limit).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocClient } from '../platform/ddb.ts';
import {
  asStructured,
  jwtEvent,
  lambdaContext,
  BEARER,
} from '../platform/middleware/fixtures.test-helpers.ts';
import { captureLogs, type LogCapture } from '../platform/middleware/log-capture.test-helpers.ts';
import { setDefaultRateLimitDeps } from '../platform/middleware/rate-limit.ts';
import {
  clearSessionCache,
  setDefaultProfileReader,
} from '../platform/middleware/session-guard.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { handler } from './handler.ts';
import { CONTACT_ID, KEY, NOW, PET_A, installDb, makeContact, newDb } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let logs: LogCapture;
afterEach(() => {
  logs.restore();
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
});

const SECRETS = [
  'ZEBRACLINIC',
  'ZEBRAVET',
  'ZEBRAPHONE',
  '5550199',
  'zebra@zebra.example',
  'ZEBRASTREET',
  'zebra-site.example',
  'ZEBRANOTE',
];
const MANY = '/v1/contacts';
const ONE = `/v1/contacts/${CONTACT_ID}`;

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
  const db = newDb();
  db.contacts = [
    makeContact({
      clinicName: 'ZEBRACLINIC',
      vetName: 'ZEBRAVET',
      email: 'zebra@zebra.example',
    }),
  ];
  installDb(ddb, db);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  logs = captureLogs();
});

describe('log hygiene', () => {
  it('[NFR-010] [NFR-014] no contact data or token in any log line, success or failure', async () => {
    const create = await call('POST', MANY, {
      headers: { 'idempotency-key': KEY },
      body: {
        clinicName: 'ZEBRACLINIC',
        vetName: 'ZEBRAVET',
        phone: '+33 1 55 50 01 99',
        email: 'zebra@zebra.example',
        address: 'ZEBRASTREET 1',
        website: 'https://zebra-site.example',
        notes: 'ZEBRANOTE',
        primaryForPetIds: [PET_A],
      },
    });
    expect(create.statusCode).toBe(201);
    await call('GET', MANY);
    await call('GET', ONE);
    // Failures: invalid body (text echoed by Zod would leak), stale version, missing contact, primary vet.
    await call('POST', MANY, {
      headers: { 'idempotency-key': `${KEY}-bad` },
      body: { clinicName: 'ZEBRACLINIC', phone: 'ZEBRAPHONE', email: 'ZEBRANOTE' },
    });
    await call('PATCH', ONE, {
      headers: { 'if-match': '"v9"' },
      body: { clinicName: 'ZEBRACLINIC', notes: 'ZEBRANOTE' },
    });
    await call('PATCH', ONE, {
      headers: { 'if-match': '"v1"' },
      body: { vetName: 'ZEBRAVET', address: 'ZEBRASTREET 2' },
    });
    await call('PUT', `/v1/pets/${PET_A}/primary-vet`, { body: { contactId: CONTACT_ID } });
    await call('PUT', `/v1/pets/${PET_A}/primary-vet`, { body: { contactId: null } });
    await call('DELETE', ONE, { headers: { 'if-match': '"v1"' } });
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    await call('POST', MANY, {
      headers: { 'idempotency-key': `${KEY}-limited` },
      body: { clinicName: 'ZEBRACLINIC', phone: '+33 1 55 50 01 99' },
    });

    const raw = logs.raw();
    expect(raw.length).toBeGreaterThan(0);
    for (const secret of SECRETS) expect(raw, secret).not.toContain(secret);
    expect(raw).not.toContain(BEARER);
    expect(raw).not.toContain(BEARER.replace('Bearer ', ''));
    expect(raw).not.toContain(KEY);
  });
});
