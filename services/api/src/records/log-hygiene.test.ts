// Log hygiene of `api-records` (CL-21) [NFR-010] [FR-082]: no record text, dosage, vet name, search term or token in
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
import { KEY, NOW, PET, RECORD_ID, makeRecord, seedRecord, setupDb } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
let logs: LogCapture;
afterEach(() => {
  logs.restore();
  expectAllCommandsSafe(ddb);
  vi.useRealTimers();
});

const SECRETS = [
  'ZEBRAPRODUCT',
  'ZEBRAVET',
  'ZEBRACLINIC',
  'ZEBRADOSE',
  'ZEBRANOTE',
  'ZEBRASEARCH',
  'ZEBRAREASON',
];
const ONE = `/v1/pets/${PET}/records/${RECORD_ID}`;
const MANY = `/v1/pets/${PET}/records`;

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
  setupDb(ddb);
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  logs = captureLogs();
});

describe('log hygiene (CL-21)', () => {
  it('[NFR-010] no record text, dosage, vet, search term or token in any log line, success or failure', async () => {
    seedRecord(ddb, makeRecord());
    const create = await call('POST', MANY, {
      headers: { 'idempotency-key': KEY },
      body: {
        category: 'vaccination',
        date: '2026-12-01',
        valences: ['distemper'],
        product: 'ZEBRAPRODUCT',
        vetName: 'ZEBRAVET',
        clinic: 'ZEBRACLINIC',
        notes: 'ZEBRANOTE',
      },
    });
    expect(create.statusCode).toBe(201);
    const medication = await call('POST', MANY, {
      headers: { 'idempotency-key': `${KEY}-med` },
      body: {
        category: 'medication',
        medication: 'ZEBRAPRODUCT',
        dosageText: 'ZEBRADOSE',
        start: '2026-12-26',
        schedule: { kind: 'times', times: ['08:00'] },
        end: { type: 'days', count: 3 },
      },
    });
    expect(medication.statusCode).toBe(201);
    // Failures: invalid body (text echoed by Zod would leak), stale version, other pet, search term, forged cursor.
    await call('POST', MANY, {
      headers: { 'idempotency-key': `${KEY}-bad` },
      body: {
        category: 'vaccination',
        date: 'not-a-date',
        product: 'ZEBRAPRODUCT',
        notes: 'ZEBRANOTE',
      },
    });
    await call('PATCH', ONE, {
      headers: { 'if-match': '"v9"' },
      body: { category: 'vaccination', product: 'ZEBRAPRODUCT', vetName: 'ZEBRAVET' },
    });
    await call('PATCH', ONE, {
      headers: { 'if-match': '"v1"' },
      body: { category: 'vaccination', product: 'ZEBRAPRODUCT', notes: 'ZEBRANOTE' },
    });
    await call('POST', `${ONE}/stop`, {
      headers: { 'if-match': '"v1"' },
      body: { stoppedOn: '2026-12-02', reason: 'ZEBRAREASON' },
    });
    await call('GET', MANY, { query: { q: 'ZEBRASEARCH' } });
    await call('GET', MANY, { query: { q: 'ZEBRASEARCH', cursor: 'ZEBRASEARCH-forged' } });
    await call('GET', `/v1/pets/01JDX5K8Q2N3V4W5X6Y7Z8A9ZZ/records`, {
      query: { q: 'ZEBRASEARCH' },
    });
    await call('DELETE', ONE, { headers: { 'if-match': '"v1"' } });
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    await call('POST', MANY, {
      headers: { 'idempotency-key': `${KEY}-limited` },
      body: {
        category: 'vaccination',
        date: '2026-12-01',
        valences: ['distemper'],
        product: 'ZEBRAPRODUCT',
      },
    });

    const raw = logs.raw();
    expect(raw.length).toBeGreaterThan(0);
    for (const secret of SECRETS) expect(raw, secret).not.toContain(secret);
    expect(raw).not.toContain(BEARER);
    expect(raw).not.toContain(BEARER.replace('Bearer ', ''));
    expect(raw).not.toContain(KEY);
  });
});
