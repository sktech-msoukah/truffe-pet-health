// `GET /v1/admin/feedback/{userId}/{feedbackId}/page` [US-072] [FR-212] [FR-194] [NFR-013] [NFR-014] (CL-21, D12).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs and bodies */
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDocumentsS3 } from '../../documents/storage.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { handler } from '../handler.ts';
import {
  FB,
  FILE1,
  IMPORT,
  NOW,
  REPORTER,
  SUB,
  auditItemsOf,
  feedbackItem,
  makeFeedbackCall,
  profile,
  reportItem,
  serveFeedback,
  setupFeedbackTest,
  teardownFeedbackTest,
} from '../test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const call = makeFeedbackCall(handler);
const audits = () => auditItemsOf(ddb.commandCalls(PutCommand));
const PAGE = `/v1/admin/feedback/${REPORTER}/${FB}/page`;
const KEY = `imports/${REPORTER}/${IMPORT}/${FILE1}/pages/2.webp`;
const reason = (res: unknown): unknown =>
  (bodyOf(res) as { details?: { reason?: unknown } }).details?.reason;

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
  serveFeedback(ddb, [profile(), reportItem()]);
  ddb.on(PutCommand).resolves({});
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownFeedbackTest();
});

describe('GET /v1/admin/feedback/{userId}/{feedbackId}/page', () => {
  it('[FR-212] support gets a 60 s presigned URL, no-store, and the entry feedback.page_viewed is written', async () => {
    const res = await call('GET', PAGE);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = bodyOf(res) as any;
    expect(body.url).toContain(KEY);
    expect(body.expiresAt).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    expect(h.sign).toHaveBeenCalledTimes(1);
    expect(h.sign.mock.calls[0]![2]).toMatchObject({ expiresIn: 60 });
    expect(h.sign.mock.calls[0]![1].input).toMatchObject({ Bucket: 'docs', Key: KEY });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: 'feedback.page_viewed',
      actorId: SUB,
      actorRoles: ['support'],
      targetType: 'feedback',
      targetId: `${REPORTER}/${FB}`,
      details: { category: 'extraction_problem' },
    });
    expect(JSON.stringify(audits()[0])).not.toContain('signed.example');
  });

  it('[FR-212] an admin without the support role gets 404, with no S3 call, URL or audit', async () => {
    setupFeedbackTest(['admin']);
    const res = await call('GET', PAGE);
    expect(res.statusCode).toBe(404);
    expect(reason(res)).toBeUndefined();
    expect(s3.commandCalls(HeadObjectCommand)).toHaveLength(0);
    expect(h.sign).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
    setupFeedbackTest(['rules-editor']);
    expect((await call('GET', PAGE)).statusCode).toBe(404);
  });

  it('[FR-212] no permission given: 404 no_page_permission; resolved or past 30 days: 404 page_permission_ended', async () => {
    serveFeedback(ddb, [profile(), reportItem({ pagePermissionUntil: undefined })]);
    const none = await call('GET', PAGE);
    expect(none.statusCode).toBe(404);
    expect(reason(none)).toBe('no_page_permission');
    serveFeedback(ddb, [profile(), feedbackItem()]);
    expect(reason(await call('GET', PAGE))).toBe('no_page_permission');
    serveFeedback(ddb, [profile(), reportItem({ pagePermissionUntil: NOW.toISOString() })]);
    expect(reason(await call('GET', PAGE))).toBe('page_permission_ended');
    serveFeedback(ddb, [
      profile(),
      reportItem({ status: 'resolved', pagePermissionUntil: undefined }),
    ]);
    expect(reason(await call('GET', PAGE))).toBe('page_permission_ended');
    expect(h.sign).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it('[FR-212] one second before the end the page is still allowed', async () => {
    serveFeedback(ddb, [
      profile(),
      reportItem({ pagePermissionUntil: new Date(NOW.getTime() + 1000).toISOString() }),
    ]);
    expect((await call('GET', PAGE)).statusCode).toBe(200);
  });

  it('[FR-212] the page object is gone: 404 page_unavailable (403 and 404 from HeadObject alike), no URL, no audit', async () => {
    for (const status of [403, 404]) {
      s3.on(HeadObjectCommand).rejects(
        Object.assign(new Error('x'), {
          name: status === 404 ? 'NotFound' : 'Forbidden',
          $metadata: { httpStatusCode: status },
        }),
      );
      const res = await call('GET', PAGE);
      expect(res.statusCode).toBe(404);
      expect(reason(res)).toBe('page_unavailable');
    }
    expect(h.sign).not.toHaveBeenCalled();
    expect(audits()).toHaveLength(0);
  });

  it('[NFR-014] if the audit write fails the answer is 503 and the URL never leaves', async () => {
    ddb.on(PutCommand).rejects(new Error('throttled'));
    const res = await call('GET', PAGE);
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain('signed.example');
    expect(res.body).not.toContain('X-Amz');
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[FR-212] an unknown report is 404; a malformed id is 400; no staff role is 404', async () => {
    expect(
      (await call('GET', `/v1/admin/feedback/${REPORTER}/01JH8Z3K6Q2W9V7R5T4N3M2P9Z/page`))
        .statusCode,
    ).toBe(404);
    expect((await call('GET', `/v1/admin/feedback/${REPORTER}/nope/page`)).statusCode).toBe(400);
    expect((await call('GET', PAGE, { claimGroups: [] })).statusCode).toBe(404);
  });
});
