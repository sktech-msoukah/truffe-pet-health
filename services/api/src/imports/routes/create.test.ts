// `POST /v1/imports` [US-044] [FR-123] [FR-124] [FR-125] [FR-126] [NFR-010] [NFR-011] (CL-02, CL-03, CL-04, CL-06, CL-30).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import { resetAiConfigCache } from '../../ai-config/read.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@aws-sdk/s3-presigned-post', () => ({ createPresignedPost: h.post }));

import { handler } from '../handler.ts';
import {
  CREATED_AT,
  DOC,
  aiConfigItem,
  FILE1,
  IMPORT,
  KEY,
  NOW,
  OTHER_SUB,
  PET,
  SUB,
  canceled,
  docItem,
  fileItem,
  idemKey,
  makeCall,
  metaItem,
  petMeta,
  profile,
  serve,
  setupRouterTest,
  spendItem,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler as never);

const importId = idFromKey(SUB, 'import', KEY);
const fileIdOf = (i: number): string => idFromKey(SUB, 'import-file', `${importId}#${i}`);
const JPEG = { mime: 'image/jpeg', sizeBytes: 123_456, label: 'ZEBRALABEL.jpg' };
const body = (over: Record<string, unknown> = {}) => ({
  target: { kind: 'pet', petId: PET },
  files: [JPEG, { mime: 'application/pdf', sizeBytes: 5000, estimatedPages: 2 }],
  ...over,
});
const post = (b: unknown = body(), headers: Record<string, string> = idemKey()) =>
  call('POST', '/v1/imports', { body: b, headers });
const issuesOf = (res: unknown) =>
  (bodyOf(res) as { details: { issues: { path: unknown[]; code: string }[] } }).details.issues;
const transactItems = () =>
  ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  h.post
    .mockReset()
    .mockImplementation((_c: unknown, o: { Key: string }) =>
      Promise.resolve({ url: 'https://s3.example', fields: { key: o.Key } }),
    );
  resetAiConfigCache();
  serve(ddb, [profile(), petMeta()]);
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('POST /v1/imports', () => {
  it('[FR-123] [FR-126] creates a draft import: META + one FILE# per source in ONE transaction, one 600 s presigned POST per upload', async () => {
    const res = await post();
    expect(res.statusCode).toBe(201);
    const out = bodyOf(res) as any;
    expect(out.import).toMatchObject({
      importId,
      status: 'draft',
      fileCount: 2,
      keepOriginals: true,
      target: { kind: 'pet', petId: PET },
      version: 1,
    });
    expect(out.import.files.map((f: any) => [f.index, f.source, f.status])).toEqual([
      [0, 'upload', 'uploading'],
      [1, 'upload', 'uploading'],
    ]);
    expect(out.uploads.map((u: any) => u.fileId)).toEqual([fileIdOf(0), fileIdOf(1)]);
    expect(Date.parse(out.uploads[0].upload.expiresAt)).toBe(NOW.getTime() + 600_000);

    const items = transactItems();
    expect(items).toHaveLength(3);
    expect(items[0].Put.Item).toMatchObject({
      PK: `IMPORT#${importId}`,
      SK: 'META',
      ownerId: SUB,
      status: 'draft',
      fileCount: 2,
      filesPending: 2,
      version: 1,
    });
    expect(items[0].Put.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(items[1].Put.Item).toMatchObject({
      SK: `FILE#${fileIdOf(0)}`,
      source: 'upload',
      status: 'uploading',
    });

    const [, opts] = h.post.mock.calls[0]!;
    expect(opts.Key).toBe(`uploads/${SUB}/imports/${importId}/${fileIdOf(0)}`);
    expect(opts.Expires).toBe(600);
    expect(opts.Conditions).toContainEqual(['content-length-range', 123_456, 123_456]);
    expect(opts.Conditions).toContainEqual(['eq', '$Content-Type', 'image/jpeg']);
    expect(Object.keys(opts.Fields)).toEqual(['Content-Type']);
  });

  it('[FR-125] a vault document is a `queued` FILE# with its pages and no upload form', async () => {
    serve(ddb, [profile(), petMeta(), docItem()]);
    const res = await post(body({ files: undefined, vaultDocIds: [DOC] }));
    expect(res.statusCode).toBe(201);
    const out = bodyOf(res) as any;
    expect(out.uploads).toEqual([]);
    expect(out.import.files[0]).toMatchObject({
      source: 'vault',
      docId: DOC,
      status: 'queued',
      pages: 2,
    });
    expect(transactItems()[0].Put.Item.filesPending).toBe(0);
    expect(h.post).not.toHaveBeenCalled();
  });

  it('[FR-123] [NFR-010] a new pet target needs no pet read', async () => {
    const res = await post(body({ target: { kind: 'new_pet' } }));
    expect(res.statusCode).toBe(201);
  });

  it('[FR-124] [US-044] without the DISC-2 acknowledgement: 409 ACKNOWLEDGEMENT_REQUIRED { docType, seq }, nothing written', async () => {
    serve(ddb, [profile({ consents: {} }), petMeta()]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'ACKNOWLEDGEMENT_REQUIRED',
      details: { docType: 'disc2', seq: 1 },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-123] [US-044] 11 uploaded files are refused (400 too_many_files)', async () => {
    const files = Array.from({ length: 11 }, () => JPEG);
    const res = await post(body({ files }));
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({
      path: ['body'],
      code: 'too_many_files',
      params: { max: 10 },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-123] [US-044] 6 uploads + 5 vault documents (11 sources) are refused with too_many_files', async () => {
    const files = Array.from({ length: 6 }, () => JPEG);
    const vaultDocIds = ['1', '2', '3', '4', '5'].map((c) => `01JH8Z3K6Q2W9V7R5T4N3M2P${c}Z`);
    const res = await post(body({ files, vaultDocIds }));
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res).map((i) => i.code)).toContain('too_many_files');
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-123] [US-044] 31 estimated pages are refused (400 too_many_pages)', async () => {
    const files = [
      { mime: 'application/pdf', sizeBytes: 100, estimatedPages: 20 },
      { mime: 'application/pdf', sizeBytes: 100, estimatedPages: 11 },
    ];
    const res = await post(body({ files }));
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual(
      expect.objectContaining({ code: 'too_many_pages', params: { max: 30 } }),
    );
  });

  it('[FR-123] a vault document counts in the 30 pages: 409 LIMIT_REACHED import_pages', async () => {
    serve(ddb, [profile(), petMeta(), docItem({ pages: 11 })]);
    const res = await post(
      body({
        files: [{ mime: 'application/pdf', sizeBytes: 100, estimatedPages: 20 }],
        vaultDocIds: [DOC],
      }),
    );
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'import_pages', max: 30 },
    });
  });

  it('[FR-123] an empty file and an unsupported type are validation errors', async () => {
    const res = await post(
      body({
        files: [
          { mime: 'image/jpeg', sizeBytes: 0 },
          { mime: 'text/plain', sizeBytes: 10 },
        ],
      }),
    );
    expect(res.statusCode).toBe(400);
    const codes = issuesOf(res).map((i) => i.code);
    expect(codes).toContain('empty_file');
    expect(codes).toContain('unsupported_type');
  });

  it("[NFR-010] another user's pet is 404 (no existence oracle)", async () => {
    serve(ddb, [profile(), petMeta({ ownerId: OTHER_SUB })]);
    const res = await post();
    expect(res.statusCode).toBe(404);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-123] a pet that is not active is 409 RESOURCE_READ_ONLY pet_not_active', async () => {
    serve(ddb, [profile(), petMeta({ status: 'deceased' })]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'pet_not_active' },
    });
  });

  it("[NFR-010] [FR-125] another user's or a missing vault document is 404", async () => {
    serve(ddb, [profile(), petMeta(), docItem({ ownerId: OTHER_SUB })]);
    const res = await post(body({ files: undefined, vaultDocIds: [DOC] }));
    expect(res.statusCode).toBe(404);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-125] a vault document that is not available is 409 document_not_available', async () => {
    serve(ddb, [profile(), petMeta(), docItem({ status: 'processing' })]);
    const res = await post(body({ files: undefined, vaultDocIds: [DOC] }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'document_not_available' } });
  });

  it('[FR-126] [NFR-011] the monthly counter at its limit is refused fast: 409 LIMIT_REACHED monthly_imports', async () => {
    serve(ddb, [
      profile(),
      petMeta(),
      {
        PK: `USER#${SUB}`,
        SK: 'QUOTA#2026-12',
        importsCounted: 20,
        importsCommitted: 18,
        pages: 40,
      },
    ]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'monthly_imports', max: 20 },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a replay of the same Idempotency-Key answers 200 + Idempotent-Replay, re-issues forms only for files still uploading, and consumes no rate-limit slot', async () => {
    serve(ddb, [
      profile({ consents: {} }),
      petMeta(),
      metaItem({
        PK: `IMPORT#${importId}`,
        GSI1SK: `IMPORT#${CREATED_AT}#${importId}`,
        status: 'draft',
        requestHash: await hashOf(),
        fileCount: 2,
        filesPending: 1,
        version: 1,
      }),
      fileItem({
        PK: `IMPORT#${importId}`,
        SK: `FILE#${fileIdOf(0)}`,
        status: 'uploading',
        declaredMime: 'image/jpeg',
        declaredSize: 123_456,
      }),
      fileItem({
        PK: `IMPORT#${importId}`,
        SK: `FILE#${fileIdOf(1)}`,
        index: 1,
        status: 'checking',
        declaredMime: 'application/pdf',
        declaredSize: 5000,
      }),
    ]);
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['idempotent-replay']).toBe('true');
    const out = bodyOf(res) as any;
    expect(out.uploads.map((u: any) => u.fileId)).toEqual([fileIdOf(0)]);
    // DISC-2 is not even read for a replay, and no rate-limit counter was touched
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] CR-007-12: a replay after submit re-issues no presigned form even for a file still uploading', async () => {
    serve(ddb, [
      profile({ consents: {} }),
      petMeta(),
      metaItem({
        PK: `IMPORT#${importId}`,
        GSI1SK: `IMPORT#${CREATED_AT}#${importId}`,
        status: 'queued',
        requestHash: await hashOf(),
        fileCount: 2,
        filesPending: 1,
        version: 2,
      }),
      fileItem({
        PK: `IMPORT#${importId}`,
        SK: `FILE#${fileIdOf(0)}`,
        status: 'uploading',
        declaredMime: 'image/jpeg',
        declaredSize: 123_456,
      }),
      fileItem({
        PK: `IMPORT#${importId}`,
        SK: `FILE#${fileIdOf(1)}`,
        index: 1,
        status: 'checking',
        declaredMime: 'application/pdf',
        declaredSize: 5000,
      }),
    ]);
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as any).uploads).toEqual([]);
  });

  it('[NFR-034] the same Idempotency-Key with another body is 409 idempotency_key_reused', async () => {
    serve(ddb, [
      profile(),
      petMeta(),
      metaItem({ PK: `IMPORT#${importId}`, status: 'draft', requestHash: 'another-body-hash' }),
      fileItem({ PK: `IMPORT#${importId}`, SK: `FILE#${fileIdOf(0)}`, status: 'uploading' }),
    ]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'idempotency_key_reused' } });
  });

  it('[NFR-034] a lost create race on the same key (META exists with the same body) is a replay', async () => {
    const store = serve(ddb, [profile(), petMeta()]);
    const hash = await hashOf();
    ddb.on(TransactWriteCommand).callsFake(() => {
      store.set(
        `IMPORT#${importId}|META`,
        metaItem({
          PK: `IMPORT#${importId}`,
          status: 'draft',
          requestHash: hash,
          fileCount: 2,
          version: 1,
        }),
      );
      store.set(
        `IMPORT#${importId}|FILE#${fileIdOf(0)}`,
        fileItem({ PK: `IMPORT#${importId}`, SK: `FILE#${fileIdOf(0)}`, status: 'uploading' }),
      );
      throw canceled([
        {
          code: 'ConditionalCheckFailed',
          item: metaItem({ PK: `IMPORT#${importId}`, requestHash: hash }),
        },
        { code: 'None' },
        { code: 'None' },
      ]);
    });
    const res = await post();
    expect(res.statusCode).toBe(200);
    expect(res.headers?.['idempotent-replay']).toBe('true');
  });

  it('[NFR-011] the create limits answer 429 with Retry-After (imports-create-sub 20/h, imports-create-ip 40/h)', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => ({
      Attributes: { count: input.Key.PK.includes('imports-create-sub') ? 21 : 1 },
    }));
    const res = await post();
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers?.['retry-after'])).toBeGreaterThan(0);
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.some((s) => s.includes('imports-create-sub'))).toBe(true);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-011] the first request consumes both create scopes (account and IP)', async () => {
    await post();
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.filter((s) => s.includes('imports-create-sub'))).toHaveLength(1);
    expect(scopes.filter((s) => s.includes('imports-create-ip'))).toHaveLength(1);
  });

  it('[NFR-034] a missing Idempotency-Key is a 400 on the header', async () => {
    const res = await post(body(), {});
    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)).toContainEqual({ path: ['header', 'Idempotency-Key'], code: 'required' });
  });

  it('[NFR-014] the response is JSON and never cached', async () => {
    const res = await post();
    expect(res.headers).toMatchObject({
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
  });

  it('[FR-123] control characters in a label are replaced by spaces and collapsed', async () => {
    await post(body({ files: [{ mime: 'image/jpeg', sizeBytes: 10, label: 'a\nb\u0000c' }] }));
    expect(transactItems()[1].Put.Item.label).toBe('a b c');
  });
});

async function hashOf(): Promise<string> {
  const { canonicalRequestHash } = await import('../repository.ts');
  return canonicalRequestHash({
    target: { kind: 'pet', petId: PET },
    files: [
      { mime: JPEG.mime, sizeBytes: JPEG.sizeBytes, label: JPEG.label },
      { mime: 'application/pdf', sizeBytes: 5000, label: undefined },
    ],
    vaultDocIds: [],
  });
}

void FILE1;
void IMPORT;

describe('POST /v1/imports with the 008 runtime configuration (CL-02, CL-04, CL-12, CL-14)', () => {
  const withConfig = (over: Record<string, unknown>, extra: Record<string, unknown>[] = []) =>
    serve(ddb, [profile(), petMeta(), aiConfigItem(over), ...(extra as never[])]);
  const issuesWithParams = (res: unknown) =>
    (bodyOf(res) as { details: { issues: { path: unknown[]; code: string; params?: unknown }[] } })
      .details.issues;

  it('[FR-197] [US-044] 5 files with a configured maximum of 4: 400 too_many_files { max: 4 }, nothing written', async () => {
    withConfig({ fileLimits: { maxFiles: 4, maxPages: 30 } });
    const res = await post(body({ files: Array.from({ length: 5 }, () => JPEG) }));
    expect(res.statusCode).toBe(400);
    expect(issuesWithParams(res)).toContainEqual({
      path: ['body'],
      code: 'too_many_files',
      params: { max: 4 },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-197] [US-044] 13 estimated pages with a configured maximum of 12: 400 too_many_pages { max: 12 }', async () => {
    withConfig({ fileLimits: { maxFiles: 10, maxPages: 12 } });
    const res = await post(
      body({ files: [{ mime: 'application/pdf', sizeBytes: 100, estimatedPages: 13 }] }),
    );
    expect(res.statusCode).toBe(400);
    expect(issuesWithParams(res)).toContainEqual({
      path: ['body'],
      code: 'too_many_pages',
      params: { max: 12 },
    });
  });

  it('[FR-197] a vault document over the configured pages: 409 import_pages with the configured max', async () => {
    withConfig({ fileLimits: { maxFiles: 10, maxPages: 5 } }, [docItem({ pages: 6 })]);
    const res = await post(body({ files: undefined, vaultDocIds: [DOC] }));
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ details: { limit: 'import_pages', max: 5 } });
  });

  it('[FR-197] [FR-198] the configured limits are pinned on META.limits at create', async () => {
    withConfig({ fileLimits: { maxFiles: 6, maxPages: 15 } });
    const res = await post();
    expect(res.statusCode).toBe(201);
    expect(transactItems()[0].Put.Item.limits).toEqual({ maxFiles: 6, maxPages: 15 });
  });

  it('[FR-148] without CONFIG#ai the deploy defaults are pinned (10 files, 30 pages)', async () => {
    await post();
    expect(transactItems()[0].Put.Item.limits).toEqual({ maxFiles: 10, maxPages: 30 });
  });

  it('[FR-148] [US-050] the configured quota is the fast refusal limit, with used and resetsOn', async () => {
    withConfig({ monthlyImportQuota: 3 }, [
      { PK: `USER#${SUB}`, SK: 'QUOTA#2026-12', importsCounted: 3 },
    ]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'monthly_imports', max: 3, used: 3, resetsOn: '2027-01-01' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-197] a lowered quota under the usage refuses (nothing already reserved is cancelled)', async () => {
    withConfig({ monthlyImportQuota: 5 }, [
      { PK: `USER#${SUB}`, SK: 'QUOTA#2026-12', importsCounted: 9 },
    ]);
    expect((await post()).statusCode).toBe(409);
  });

  it('[FR-149] [US-067] paused: 409 ai_spend_cap { resumesOn }, nothing written', async () => {
    withConfig({ spendCapMicroUsd: 2000 }, [spendItem(2000)]);
    const res = await post();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'ai_spend_cap', resumesOn: '2027-01-01' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-149] a cap of 0 refuses with no resumesOn', async () => {
    withConfig({ spendCapMicroUsd: 0 });
    const res = await post();
    expect((bodyOf(res) as any).details).toEqual({ limit: 'ai_spend_cap' });
  });

  it('[FR-149] a replay of an existing import is still answered while paused', async () => {
    serve(ddb, [
      profile(),
      petMeta(),
      aiConfigItem({ spendCapMicroUsd: 0 }),
      metaItem({ PK: `IMPORT#${importId}`, status: 'draft', requestHash: 'x' }),
    ]);
    const first = await post();
    // same key, other body hash: 409 idempotency_key_reused proves the replay path ran before the pause check
    expect(bodyOf(first)).toMatchObject({ details: { reason: 'idempotency_key_reused' } });
  });
});
