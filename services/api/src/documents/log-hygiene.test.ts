// Log hygiene of `api-documents` and the document processor [NFR-010] [NFR-014] [NFR-021] [FR-114] [FR-118]:
// no title, note, S3 key, presigned URL or token in any log line, whatever the outcome (success, validation failure,
// conflict, not found, 503, rate limit). CL-21.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { sdkStreamMixin } from '@smithy/util-stream';
import { mockClient } from 'aws-sdk-client-mock';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLimitsCache } from '../platform/app-config.ts';
import { resetDocClient } from '../platform/ddb.ts';
import { setTransactSleep } from '../pets/common.ts';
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
import { makeJpegWithGps } from '../doc-processor/test-docs.ts';
import { processDocumentScanned, setVaultDeps } from '../doc-processor/vault.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ post: vi.fn(), sign: vi.fn() }));
vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: h.post }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { setDocumentsClock } from './clock.ts';
import { handler } from './handler.ts';
import {
  DOC,
  NOW,
  PET,
  REC,
  SUB,
  counters,
  docItem,
  petMeta,
  profile,
  serve,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
let logs: LogCapture;
afterEach(() => {
  logs.restore();
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
  vi.useRealTimers();
});

const SECRETS = ['ZEBRATITLE', 'ZEBRANOTE', 'ZEBRAEDIT', 'signed.example', 'X-Amz-Signature'];
const KEY = 'key-0123456789abcdef';
const MANY = '/v1/documents';
const ONE = `/v1/documents/${DOC}`;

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
  s3.reset();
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
      Promise.resolve({ url: 'https://s3.signed.example', fields: { key: o.Key } }),
    );
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, command: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${command.input.Key}?X-Amz-Signature=abc`),
    );
  ddb.on(UpdateCommand).resolves({ Attributes: { count: 1 } });
  ddb.on(TransactWriteCommand).resolves({});
  serve(ddb, [
    profile(),
    petMeta(),
    counters(),
    docItem({ title: 'ZEBRATITLE', notes: 'ZEBRANOTE' }),
  ]);
  logs = captureLogs();
});

describe('[NFR-014] log hygiene: api-documents', () => {
  it('[NFR-014] [FR-114] [FR-118] no title, note, key, URL or token in any log line, success or failure', async () => {
    const upload = {
      files: [
        {
          mime: 'application/pdf',
          sizeBytes: 1000,
          title: 'ZEBRATITLE',
          notes: 'ZEBRANOTE',
          docType: 'vaccination_record',
          petIds: [PET],
        },
      ],
    };
    expect(
      (await call('POST', `${MANY}/uploads`, { headers: { 'idempotency-key': KEY }, body: upload }))
        .statusCode,
    ).toBe(201);
    await call('GET', MANY);
    await call('GET', ONE);
    await call('GET', `${ONE}/view`);
    await call('GET', `${ONE}/download`);
    // Failures: invalid body (text echoed by Zod would leak), stale version, missing If-Match, unknown document.
    await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': `${KEY}-bad` },
      body: { files: [{ title: 'ZEBRATITLE', notes: 'ZEBRANOTE', mime: 'ZEBRATITLE' }] },
    });
    await call('PATCH', ONE, {
      headers: { 'if-match': '"v9"' },
      body: { title: 'ZEBRAEDIT', notes: 'ZEBRANOTE' },
    });
    await call('PATCH', ONE, { body: { title: 'ZEBRAEDIT' } });
    await call('PATCH', ONE, { headers: { 'if-match': '"v3"' }, body: { title: 'ZEBRAEDIT' } });
    await call('DELETE', ONE, { headers: { 'if-match': '"v3"' } });
    serve(ddb, [profile()]);
    await call('GET', ONE);
    await call('GET', `${ONE}/download`);
    ddb.on(TransactWriteCommand).rejects(new Error('ZEBRATITLE vault/secret-key'));
    await call('PUT', `/v1/pets/${PET}/records/${REC}/documents/${DOC}`);
    ddb.on(UpdateCommand).resolves({ Attributes: { count: 100000 } });
    await call('POST', `${MANY}/uploads`, {
      headers: { 'idempotency-key': `${KEY}-limited` },
      body: upload,
    });

    const raw = logs.raw();
    expect(raw.length).toBeGreaterThan(0);
    for (const secret of SECRETS) expect(raw, secret).not.toContain(secret);
    expect(raw).not.toContain('vault/');
    expect(raw).not.toContain('uploads/');
    expect(raw).not.toContain(BEARER);
    expect(raw).not.toContain(BEARER.replace('Bearer ', ''));
    expect(raw).not.toContain(KEY);
  });
});

describe('[NFR-021] log hygiene: doc-processor vault branch', () => {
  const ref = { sub: SUB, docId: DOC };
  const pending = () =>
    docItem({
      status: 'pending_upload',
      title: 'ZEBRATITLE',
      notes: 'ZEBRANOTE',
      expiresAt: Math.floor(NOW.getTime() / 1000) + 3600,
    });
  const stage = (bytes: Buffer) =>
    s3.on(GetObjectCommand).callsFake(() => ({ Body: sdkStreamMixin(Readable.from([bytes])) }));

  beforeEach(() => {
    setVaultDeps({ now: () => NOW, sleep: () => Promise.resolve(), random: () => 0 });
    serve(ddb, [pending()]);
    ddb.on(UpdateCommand).callsFake((input: { ConditionExpression?: string }) => ({
      Attributes: {
        ...pending(),
        status: input.ConditionExpression?.includes(':pending') ? 'processing' : 'rejected',
        version: 2,
      },
    }));
    ddb.on(TransactWriteCommand).resolves({});
    s3.on(PutObjectCommand).resolves({});
    s3.on(DeleteObjectCommand).resolves({});
    s3.on(DeleteObjectsCommand).resolves({});
  });

  it('[NFR-021] [CL-21] no title, note, S3 key, EXIF value or version id in any line (available, rejected, gone)', async () => {
    stage(await makeJpegWithGps(320, 240));
    expect(await processDocumentScanned(ref, 'clean', 'v-secret-version')).toBe('available');
    stage(Buffer.from('not a document at all'));
    expect(await processDocumentScanned(ref, 'clean', 'v-secret-version')).toBe(
      'unsupported_format',
    );
    expect(await processDocumentScanned(ref, 'infected', 'v-secret-version')).toBe('infected');
    serve(ddb, []);
    expect(await processDocumentScanned(ref, 'clean', 'v-secret-version')).toBe('gone');

    const raw = logs.raw();
    expect(raw.length).toBeGreaterThan(0);
    for (const secret of ['ZEBRATITLE', 'ZEBRANOTE', 'v-secret-version', 'GPS']) {
      expect(raw, secret).not.toContain(secret);
    }
    expect(raw).not.toContain('vault/');
    expect(raw).not.toContain('uploads/');
  });

  it('[NFR-021] [L-3] an escaping S3 AccessDenied is logged and rethrown without its message, ARN or key', async () => {
    const { handler: processorHandler } = await import('../doc-processor/handler.ts');
    process.env.APP_ENV = 'dev';
    const bucket = 'truffe-pet-health-dev-documents-123456789012';
    process.env.DOCUMENTS_BUCKET = bucket;
    const arn = `arn:aws:s3:::${bucket}/uploads/${SUB}/docs/${DOC}`;
    s3.on(GetObjectCommand).rejects(
      Object.assign(new Error(`not authorized on ${arn}`), {
        name: 'AccessDenied',
        $metadata: { httpStatusCode: 403 },
      }),
    );
    const event = {
      source: 'truffe.av',
      'detail-type': 'ScanCompleted',
      detail: {
        env: 'dev',
        bucket,
        key: `uploads/${SUB}/docs/${DOC}`,
        versionId: 'v-secret-version',
        status: 'clean',
        engine: 'clamav-1.4',
        dbVersion: 'daily-27000',
        scannedAt: '2026-12-23T10:00:00Z',
      },
    };
    const err = await processorHandler(event).catch((e: unknown) => e as Error);
    expect((err as Error).message).toBe('DocumentProcessingFailed:AccessDenied');
    const raw = logs.raw();
    for (const secret of ['ZEBRATITLE', 'v-secret-version', arn, SUB]) {
      expect(raw, secret).not.toContain(secret);
    }
    expect(raw).not.toContain('uploads/');
    expect(raw).toContain('DocProcessorFailed');
  });
});
