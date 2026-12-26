// Tests of the presigned addresses (plan D5, D16; CL-04, CL-07, CL-09) [FR-114] [FR-116] [FR-121] [NFR-009] [NFR-012].
/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers and untyped mock inputs */
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ post: vi.fn(), sign: vi.fn() }));
vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: h.post }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { setDocumentsClock } from './clock.ts';
import {
  THUMB_URL_VALIDITY_SECONDS,
  createUploadPost,
  getDownloadUrl,
  getViewerUrls,
  thumbSigningDate,
  thumbnailUrl,
} from './presign.ts';
import { DOC, NOW, SUB, docItem, serve } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});
beforeEach(() => {
  ddb.reset();
  h.post.mockReset().mockResolvedValue({
    url: 'https://s3.example/bucket',
    fields: { key: 'k', 'Content-Type': 'image/png' },
  });
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, command: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${command.input.Key}`),
    );
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  setDocumentsClock(() => NOW);
});

describe('[FR-114] presigned POST (D5)', () => {
  it('[FR-114] pins the exact key, the type and EXACTLY the declared size, 600 s, no tagging, ACL or SSE field', async () => {
    const post = await createUploadPost({
      sub: SUB,
      docId: DOC,
      mime: 'image/png',
      sizeBytes: 4321,
    });
    const options = h.post.mock.calls[0]![1] as {
      Bucket: string;
      Key: string;
      Fields: Record<string, string>;
      Conditions: unknown[];
      Expires: number;
    };
    expect(options.Bucket).toBe('docs');
    expect(options.Key).toBe(`uploads/${SUB}/docs/${DOC}`);
    expect(options.Conditions).toEqual([
      ['content-length-range', 4321, 4321],
      ['eq', '$Content-Type', 'image/png'],
    ]);
    expect(options.Expires).toBe(600);
    expect(Object.keys(options.Fields)).toEqual(['Content-Type']);
    const everything = JSON.stringify(options).toLowerCase();
    for (const forbidden of ['tagging', 'acl', 'x-amz-server-side-encryption']) {
      expect(everything).not.toContain(forbidden);
    }
    expect(post.expiresAt).toBe('2026-12-26T09:10:00.000Z');
  });
});

describe('[FR-116] viewer, download and thumbnail addresses (CL-07, CL-09)', () => {
  it('[FR-121] viewer: one 300 s address per page with the reserved sizes, signed at the injected time', async () => {
    serve(ddb, [docItem()]);
    const out = await getViewerUrls(SUB, DOC);
    expect(out).toMatchObject({
      docId: DOC,
      kind: 'image',
      expiresAt: '2026-12-26T09:05:00.000Z',
      pages: [
        {
          n: 1,
          url: `https://signed.example/vault/${SUB}/${DOC}/pages/1.webp`,
          width: 1200,
          height: 1600,
        },
        {
          n: 2,
          url: `https://signed.example/vault/${SUB}/${DOC}/pages/2.webp`,
          width: 1200,
          height: 1600,
        },
      ],
    });
    expect(h.sign.mock.calls[0]![2]).toEqual({ expiresIn: 300, signingDate: NOW });
  });

  it('[FR-116] a PDF is a pdf kind (its pages are images, never the PDF itself)', async () => {
    serve(ddb, [docItem({ mime: 'application/pdf', pages: 1, pageSizes: [[100, 200]] })]);
    const out = await getViewerUrls(SUB, DOC);
    expect(out.kind).toBe('pdf');
    expect(out.pages.map((p) => p.url).join()).not.toContain('original');
  });

  it('[FR-121] download: attachment with an RFC 5987 name, the stored type, 300 s', async () => {
    serve(ddb, [docItem({ title: 'Passeport d\u2019\u00c9lo "x"/y' })]);
    const out = await getDownloadUrl(SUB, DOC);
    const command = h.sign.mock.calls[0]![1] as {
      input: { Key: string; ResponseContentDisposition: string; ResponseContentType: string };
    };
    expect(command.input.Key).toBe(`vault/${SUB}/${DOC}/original`);
    expect(command.input.ResponseContentType).toBe('image/jpeg');
    expect(command.input.ResponseContentDisposition).toMatch(/^attachment; filename\*=UTF-8''/);
    expect(command.input.ResponseContentDisposition).not.toContain('"');
    expect(out).toMatchObject({
      mime: 'image/jpeg',
      sizeBytes: 1500,
      fileName: expect.stringMatching(/\.jpg$/),
    });
    expect(h.sign.mock.calls[0]![2]).toMatchObject({ expiresIn: 300 });
  });

  it.each(['pending_upload', 'processing', 'rejected', 'deleting'])(
    '[FR-121] [NFR-012] no address for a %s document (409 RESOURCE_READ_ONLY)',
    async (status) => {
      serve(ddb, [docItem({ status })]);
      await expect(getViewerUrls(SUB, DOC)).rejects.toMatchObject({ code: 'RESOURCE_READ_ONLY' });
      await expect(getDownloadUrl(SUB, DOC)).rejects.toMatchObject({
        details: { reason: status === 'deleting' ? 'document_deleting' : 'document_not_available' },
      });
      expect(h.sign).not.toHaveBeenCalled();
    },
  );

  it('[NFR-010] another account or a missing document is 404', async () => {
    serve(ddb, []);
    await expect(getViewerUrls(SUB, DOC)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-116] thumbnails are signed at the quarter hour, valid 30 minutes from it (at least 15 remain)', async () => {
    setDocumentsClock(() => new Date('2026-12-26T09:14:59.000Z'));
    await thumbnailUrl(SUB, DOC);
    expect(h.sign.mock.calls[0]![2]).toEqual({
      expiresIn: THUMB_URL_VALIDITY_SECONDS,
      signingDate: new Date('2026-12-26T09:00:00.000Z'),
    });
    expect(thumbSigningDate(new Date('2026-12-26T09:15:00.000Z')).toISOString()).toBe(
      '2026-12-26T09:15:00.000Z',
    );
  });
});
