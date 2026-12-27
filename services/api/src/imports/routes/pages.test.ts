// `GET /v1/imports/{importId}/files/{fileId}/pages` [US-047] [FR-136] [NFR-009] [NFR-010] [NFR-014] (CL-17, D19).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { handler } from '../handler.ts';
import {
  DOC,
  FILE1,
  FILE2,
  IMPORT,
  NOW,
  OTHER_SUB,
  SUB,
  fileItem,
  makeCall,
  metaItem,
  petMeta,
  profile,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler as never);
const pagesOf = (fileId: string) => `/v1/imports/${IMPORT}/files/${fileId}/pages`;

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, cmd: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${cmd.input.Key}?X-Amz-Signature=abc`),
    );
  serve(ddb, [
    profile(),
    petMeta(),
    metaItem(),
    fileItem(),
    fileItem({
      SK: `FILE#${FILE2}`,
      index: 1,
      source: 'vault',
      docId: DOC,
      pages: 1,
      pageSizes: [[1600, 1200]],
    }),
  ]);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('GET /v1/imports/{importId}/files/{fileId}/pages', () => {
  it('[FR-136] returns one 300 s URL per page of an uploaded file with its size, never cached', async () => {
    const res = await call('GET', pagesOf(FILE1));
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['cache-control']).toBe('no-store');
    const out = bodyOf(res) as any;
    expect(out.fileId).toBe(FILE1);
    expect(out.pages).toHaveLength(2);
    expect(out.pages[0]).toMatchObject({
      page: 1,
      width: 1200,
      height: 1568,
      expiresAt: new Date(NOW.getTime() + 300_000).toISOString(),
    });
    expect(out.pages[0].url).toContain(`imports/${SUB}/${IMPORT}/${FILE1}/pages/1.webp`);
    expect(h.sign.mock.calls[0]![2]).toMatchObject({ expiresIn: 300 });
  });

  it('[FR-125] [FR-136] a vault source reads the 006 vault renditions', async () => {
    const out = bodyOf(await call('GET', pagesOf(FILE2))) as any;
    expect(out.pages[0].url).toContain(`vault/${SUB}/${DOC}/pages/1.webp`);
  });

  it('[FR-136] CR-007-13: a confirmed import whose originals job is done answers 409 file_not_available for an uploaded file, not for a vault source', async () => {
    serve(ddb, [
      profile(),
      petMeta(),
      metaItem({
        status: 'confirmed',
        originalsJob: { invokedAt: '2026-12-26T08:00:00.000Z', status: 'done' },
      }),
      fileItem(),
      fileItem({
        SK: `FILE#${FILE2}`,
        index: 1,
        source: 'vault',
        docId: DOC,
        pages: 1,
        pageSizes: [[1600, 1200]],
      }),
    ]);
    const gone = await call('GET', pagesOf(FILE1));
    expect(gone.statusCode).toBe(409);
    expect(bodyOf(gone)).toMatchObject({ details: { reason: 'file_not_available' } });
    expect((await call('GET', pagesOf(FILE2))).statusCode).toBe(200);
  });

  it("[NFR-010] another user's import and a file of another import are 404", async () => {
    serve(ddb, [profile(), metaItem({ ownerId: OTHER_SUB }), fileItem()]);
    expect((await call('GET', pagesOf(FILE1))).statusCode).toBe(404);
    serve(ddb, [profile(), metaItem(), fileItem()]);
    expect((await call('GET', pagesOf(FILE2))).statusCode).toBe(404);
  });

  it('[FR-136] before review the pages are not available: 409 import_not_ready; a failed file 409 file_not_available', async () => {
    serve(ddb, [profile(), metaItem({ status: 'processing' }), fileItem()]);
    let res = await call('GET', pagesOf(FILE1));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'import_not_ready' } });
    serve(ddb, [
      profile(),
      metaItem(),
      fileItem({ status: 'failed', reason: 'corrupted', pages: undefined }),
    ]);
    res = await call('GET', pagesOf(FILE1));
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'file_not_available' } });
  });

  it('[NFR-014] the presigned URLs never reach the logs', async () => {
    const { captureLogs } = await import('../../platform/middleware/log-capture.test-helpers.ts');
    const logs = captureLogs();
    await call('GET', pagesOf(FILE1));
    logs.restore();
    expect(logs.raw()).not.toContain('X-Amz-Signature');
    expect(logs.raw()).not.toContain('signed.example');
  });
});
