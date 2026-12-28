// Log hygiene of the feedback Lambda [NFR-021] [NFR-014] [FR-211] [FR-212]: no report text, no field value, no idempotency key,
// no cursor, no S3 key and no presigned URL in any log line, on success and on failure paths.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- untyped mock bodies */
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, PutCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocumentsS3 } from '../documents/storage.ts';
import { bodyOf } from '../platform/middleware/fixtures.test-helpers.ts';
import { captureLogs, type LogCapture } from '../platform/middleware/log-capture.test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { handler } from './handler.ts';
import {
  FB,
  FB2,
  FILE1,
  IMPORT,
  KEY,
  PROP1,
  feedbackItem,
  idemKey,
  ifMatch,
  itemPath,
  makeFeedbackCall,
  metaItem,
  fileItem,
  proposalItem,
  profile,
  reportItem,
  serveFeedback,
  setupFeedbackTest,
  teardownFeedbackTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const call = makeFeedbackCall(handler);
let logs: LogCapture;

const SECRET_TEXT = 'ZEBRASECRET le lot est A123B';
const VALUE = 'Rabisin-SECRETVALUE';

const FORBIDDEN = [
  SECRET_TEXT,
  'ZEBRASECRET',
  VALUE,
  'A123B',
  KEY,
  'imports/',
  'vault/',
  'uploads/',
  'X-Amz',
  'Signature',
  'signed.example',
  '.webp',
];

beforeEach(() => {
  ddb.reset();
  s3.reset();
  resetDocumentsS3();
  setupFeedbackTest(['support']);
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, cmd: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${cmd.input.Key}?X-Amz-Signature=abc`),
    );
  s3.on(HeadObjectCommand).resolves({});
  serveFeedback(ddb, [
    profile(),
    metaItem(),
    fileItem(),
    proposalItem({
      fields: {
        product: { value: VALUE, status: 'found', sources: [{ fileId: FILE1, page: 2 }] },
      },
    }),
    feedbackItem({ __id: FB, text: SECRET_TEXT }),
    reportItem({ __id: FB2, text: SECRET_TEXT, createdAt: '2026-12-21T08:00:00.000Z' }),
  ]);
  ddb.on(PutCommand).resolves({});
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
  expectAllCommandsSafe(ddb);
  teardownFeedbackTest();
});

describe('[NFR-021] feedback logs carry ids, categories and counts only', () => {
  it('create, report, list, detail, page, resolve and the failure paths log no text, value, key, cursor or URL', async () => {
    const created = await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: SECRET_TEXT, context: { screen: '/app/calendar' } },
    });
    expect(created.statusCode).toBe(201);
    const report = await call('POST', '/v1/feedback', {
      headers: idemKey('key-report-0123456789'),
      body: {
        category: 'extraction_problem',
        text: SECRET_TEXT,
        importRef: { importId: IMPORT, proposalId: PROP1, field: 'product', allowPage: true },
      },
    });
    expect(report.statusCode).toBe(201);
    // failures: validation (too long), replay with another body, unknown field, rate limit not needed
    await call('POST', '/v1/feedback', {
      headers: idemKey('key-long-0123456789'),
      body: { category: 'bug', text: SECRET_TEXT + 'x'.repeat(2100) },
    });
    await call('POST', '/v1/feedback', {
      headers: idemKey(),
      body: { category: 'idea', text: `${SECRET_TEXT} changed` },
    });

    const list = await call('GET', '/v1/admin/feedback', { query: { limit: '1' } });
    const cursor = (bodyOf(list) as any).nextCursor as string;
    expect(cursor).toBeTruthy();
    await call('GET', '/v1/admin/feedback', { query: { limit: '1', cursor } });
    await call('GET', '/v1/admin/feedback', { query: { category: 'idea' } });
    expect((await call('GET', itemPath(FB))).statusCode).toBe(200);
    const page = await call('GET', `${itemPath(FB2)}/page`);
    expect(page.statusCode).toBe(200);
    expect((bodyOf(page) as any).url).toContain('signed.example');
    expect(
      (await call('POST', `${itemPath(FB)}/resolve`, { headers: ifMatch(1) })).statusCode,
    ).toBe(200);
    // audit failure on detail and page: 503
    ddb.on(PutCommand).rejects(new Error('boom'));
    expect((await call('GET', itemPath(FB2))).statusCode).toBe(503);
    expect((await call('GET', `${itemPath(FB2)}/page`)).statusCode).toBe(503);
    // transaction failure on resolve
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    await call('POST', `${itemPath(FB2)}/resolve`, { headers: ifMatch(1) });

    const lines = logs.lines();
    expect(lines.length).toBeGreaterThan(5);
    const raw = logs.raw();
    for (const s of [...FORBIDDEN, cursor]) {
      expect(raw, `a log line contains "${s}"`).not.toContain(s);
    }
    const events = JSON.stringify(lines);
    expect(events).toContain('FeedbackCreated');
    expect(events).toContain('FeedbackListed');
    expect(events).toContain('FeedbackPageViewed');
    expect(events).toContain('FeedbackResolved');
    // CR-09: the 503 paths log a data-free AuditWriteFailed event
    const failed = lines.filter((l) => l.event === 'AuditWriteFailed');
    expect(failed.length).toBeGreaterThanOrEqual(2);
    for (const l of failed) {
      expect(l).toMatchObject({ errorName: 'AuditWriteError' });
      expect(typeof l.action).toBe('string');
      expect(typeof l.correlationId).toBe('string');
    }
  });
});
