// Log hygiene of `api-imports` [NFR-010] [NFR-014] [NFR-021] [FR-123] [FR-126] (CL-32): no fixture value, label, pet name,
// S3 key, presigned URL or token in any log line, whatever the outcome (success, validation failure, conflict, not found,
// 503, rate limit). The worker and the preparation branch carry their own log assertions (their test files).
/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { BatchWriteCommand, DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureLogs, type LogCapture } from '../platform/middleware/log-capture.test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ post: vi.fn(), sign: vi.fn() }));
vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: h.post }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { handler } from './handler.ts';
import {
  FILE1,
  IMPORT,
  KEY,
  PET,
  SUB,
  fileItem,
  groupItem,
  idemKey,
  ifMatch,
  makeCall,
  metaItem,
  petMeta,
  profile,
  proposalItem,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from './routes/test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const call = makeCall(handler as never);
let logs: LogCapture;

const SECRETS = [
  'ZEBRALABEL',
  'ZEBRAPET',
  'X-Amz-Signature',
  'signed.example',
  'uploads/',
  'imports/' + SUB,
  '250269800000678',
  'Bearer ',
  'eyJraWQi',
];

beforeEach(() => {
  ddb.reset();
  s3.reset();
  setupRouterTest();
  logs = captureLogs();
  h.post
    .mockReset()
    .mockImplementation((_c: unknown, o: { Key: string }) =>
      Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
    );
  h.sign.mockReset().mockResolvedValue('https://signed.example/k?X-Amz-Signature=abc');
  serve(ddb, [
    profile(),
    petMeta({ name: 'ZEBRAPET' }),
    metaItem({ groups: [groupItem()] }),
    fileItem(),
    proposalItem(),
  ]);
  s3.on(ListObjectsV2Command).resolves({
    Contents: [{ Key: `uploads/${SUB}/imports/${IMPORT}/${FILE1}` }],
  });
  s3.on(DeleteObjectsCommand).resolves({});
  ddb.on(BatchWriteCommand).resolves({});
});
afterEach(() => {
  logs.restore();
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

const ONE = `/v1/imports/${IMPORT}`;

describe('api-imports log hygiene', () => {
  it('[NFR-021] no personal value, label, pet name, key, URL or token in any log line of any route and outcome', async () => {
    await call('POST', '/v1/imports', {
      body: {
        target: { kind: 'pet', petId: PET },
        files: [{ mime: 'image/jpeg', sizeBytes: 100, label: 'ZEBRALABEL.jpg' }],
      },
      headers: idemKey(KEY),
    });
    await call('POST', '/v1/imports', {
      body: { files: [{ mime: 'text/plain', sizeBytes: 0, label: 'ZEBRALABEL' }] },
      headers: idemKey(),
    });
    await call('GET', '/v1/imports');
    await call('GET', ONE);
    await call('GET', `/v1/imports/${'0'.repeat(26)}`);
    await call('GET', `${ONE}/files/${FILE1}/pages`);
    await call('PATCH', ONE, { body: { keepOriginals: false }, headers: ifMatch(4) });
    await call('PATCH', ONE, { body: { keepOriginals: false }, headers: ifMatch(1) });
    await call('POST', `${ONE}/retry`, { headers: idemKey() });
    await call('POST', `${ONE}/submit`, { headers: idemKey() });
    s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'uploads/secret', Code: 'x' }] });
    await call('DELETE', ONE, { headers: ifMatch(4) });
    ddb.on(UpdateCommand).callsFake(() => ({ Attributes: { count: 99999 } }));
    await call('POST', '/v1/imports', {
      body: {
        target: { kind: 'new_pet' },
        files: [{ mime: 'image/jpeg', sizeBytes: 100, label: 'ZEBRALABEL' }],
      },
      headers: idemKey('key-another-0123456789'),
    });
    logs.restore();
    const raw = logs.raw();
    expect(raw.length).toBeGreaterThan(0);
    for (const secret of SECRETS) expect(raw).not.toContain(secret);
  });

  it('[NFR-021] the lifecycle events log ids, statuses and counts only', async () => {
    await call('DELETE', ONE, { headers: ifMatch(4) });
    logs.restore();
    const events = logs
      .lines()
      .filter((l) => typeof l.event === 'string' && String(l.event).startsWith('Import'));
    expect(events.map((e) => e.event)).toContain('ImportDiscarded');
    for (const e of events) {
      for (const [k, v] of Object.entries(e)) {
        if (
          [
            'event',
            'importId',
            'correlationId',
            'message',
            'level',
            'timestamp',
            'service',
            'app',
            'env',
            'version',
            'cold_start',
            'correlation_id',
            'sampling_rate',
          ].includes(k)
        )
          continue;
        if (k.startsWith('function_')) continue;
        expect(['number', 'boolean', 'string']).toContain(typeof v);
        if (typeof v === 'string') expect(v.length).toBeLessThan(30);
      }
    }
  });
});
