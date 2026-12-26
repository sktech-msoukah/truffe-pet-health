// Tests of the vault lists (006-B, 006-C, 006-D; CL-13, T002 F-03) [US-042] [FR-114] [FR-115] [FR-116] [NFR-010].
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ListDocumentsQuerySchema } from '@truffe-pet-health/shared/api/documents';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCursorKeyCache } from '../platform/cursor.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { setDocumentsClock } from './clock.ts';
import { listDocuments } from './list.ts';
import { DOC, DOC2, NOW, OTHER_SUB, PET, SUB, docItem, petMeta, serve } from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const ssm = mockClient(SSMClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});

const query = (raw: Record<string, string> = {}) => ListDocumentsQuerySchema.parse(raw);
const queries = () => ddb.commandCalls(QueryCommand).map((c) => c.args[0].input);
const doc2 = (over: Record<string, unknown> = {}) =>
  docItem({
    SK: `DOC#${DOC2}`,
    docId: DOC2,
    LSI1SK: `DOC#2026-02-01#${DOC2}`,
    title: 'Facture',
    docType: 'invoice',
    ...over,
  });

beforeEach(() => {
  ddb.reset();
  ssm.reset();
  ssm.on(GetParameterCommand).resolves({ Parameter: { Value: 'a-very-secret-cursor-key' } });
  resetCursorKeyCache();
  h.sign
    .mockReset()
    .mockImplementation((_c: unknown, command: { input: { Key: string } }) =>
      Promise.resolve(`https://signed.example/${command.input.Key}`),
    );
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.APP_ENV = 'dev';
  process.env.DOCUMENTS_BUCKET = 'docs';
  setDocumentsClock(() => NOW);
  serve(ddb, [petMeta(), docItem(), doc2()]);
});

describe('[FR-114] all documents (006-B)', () => {
  it('[FR-114] queries LSI1 of the user partition, newest first, and maps the list item with a thumbnail', async () => {
    ddb.on(QueryCommand).resolves({ Items: [docItem(), doc2()] });
    const page = await listDocuments(SUB, query());
    expect(queries()[0]).toMatchObject({
      IndexName: 'LSI1',
      ScanIndexForward: false,
      Limit: 50,
      ExpressionAttributeValues: { ':pk': `USER#${SUB}`, ':prefix': 'DOC#' },
    });
    expect(page.items[0]).toEqual({
      docId: DOC,
      title: 'Attestation',
      docType: 'insurance_certificate',
      docDate: '2026-03-14',
      petIds: [PET],
      status: 'available',
      mime: 'image/jpeg',
      sizeBytes: 1500,
      pages: 2,
      thumbUrl: `https://signed.example/vault/${SUB}/${DOC}/thumb.webp`,
      linkCount: 0,
      createdAt: '2026-12-01T09:00:00.000Z',
      updatedAt: '2026-12-01T09:00:40.000Z',
      version: 3,
    });
    expect(page.nextCursor).toBeUndefined();
  });

  it('[FR-119] rejected items carry their reason and no thumbnail; processing_failed is derived after 15 minutes', async () => {
    const stale = new Date(NOW.getTime() - 20 * 60_000).toISOString();
    ddb.on(QueryCommand).resolves({
      Items: [
        docItem({
          status: 'rejected',
          reason: 'password_protected',
          thumbKey: undefined,
          mime: undefined,
          sizeBytes: undefined,
          pages: undefined,
        }),
        doc2({ status: 'processing', processingStartedAt: stale, thumbKey: undefined }),
      ],
    });
    const { items } = await listDocuments(SUB, query());
    expect(items[0]).toMatchObject({ status: 'rejected', reason: 'password_protected' });
    expect(items[0]).not.toHaveProperty('thumbUrl');
    expect(items[1]).toMatchObject({ status: 'rejected', reason: 'processing_failed' });
    expect(h.sign).not.toHaveBeenCalled();
  });

  it('[FR-114] an expired pending item is omitted (isExpired on every read)', async () => {
    const past = Math.floor(NOW.getTime() / 1000) - 5;
    ddb
      .on(QueryCommand)
      .resolves({ Items: [docItem({ status: 'pending_upload', expiresAt: past }), doc2()] });
    const { items } = await listDocuments(SUB, query());
    expect(items.map((i) => i.docId)).toEqual([DOC2]);
  });

  it('[FR-115] the type filter goes through placeholders and the cursor is bound to it', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [doc2()],
      LastEvaluatedKey: { PK: `USER#${SUB}`, SK: `DOC#${DOC2}`, LSI1SK: `DOC#2026-02-01#${DOC2}` },
    });
    const first = await listDocuments(SUB, query({ types: 'invoice,lab_result', limit: '1' }));
    expect(queries()[0]!.FilterExpression).toBe('#docType IN (:t0, :t1)');
    expect(first.nextCursor).toBeDefined();
    await listDocuments(
      SUB,
      query({ types: 'invoice,lab_result', limit: '1', cursor: first.nextCursor! }),
    );
    expect(queries()[1]!.ExclusiveStartKey).toEqual({
      PK: `USER#${SUB}`,
      SK: `DOC#${DOC2}`,
      LSI1SK: `DOC#2026-02-01#${DOC2}`,
    });
    // Same cursor, other filter: refused.
    await expect(
      listDocuments(SUB, query({ types: 'invoice', limit: '1', cursor: first.nextCursor! })),
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
    // Same cursor, other caller: refused.
    await expect(
      listDocuments(
        OTHER_SUB,
        query({ types: 'invoice,lab_result', limit: '1', cursor: first.nextCursor! }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' });
  });
});

describe('[FR-115] one pet (006-C)', () => {
  it('[FR-115] checks ownership strongly, queries the PDOC# copies on LSI1 and returns the full documents', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        { PK: `PET#${PET}`, SK: `PDOC#${DOC}`, LSI1SK: `PDOC#2026-03-14#${DOC}`, docId: DOC },
      ],
    });
    const page = await listDocuments(SUB, query({ petId: PET }));
    expect(queries()[0]).toMatchObject({
      IndexName: 'LSI1',
      ExpressionAttributeValues: { ':pk': `PET#${PET}`, ':prefix': 'PDOC#' },
    });
    expect(page.items.map((i) => i.docId)).toEqual([DOC]);
    expect(page.items[0]!.petIds).toEqual([PET]);
  });

  it('[NFR-010] a pet of another account is 404 and nothing is queried', async () => {
    serve(ddb, [petMeta({ ownerId: OTHER_SUB })]);
    await expect(listDocuments(SUB, query({ petId: PET }))).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(queries()).toHaveLength(0);
  });

  it('[FR-114] an archived pet keeps its documents readable', async () => {
    serve(ddb, [petMeta({ status: 'deceased' }), docItem()]);
    ddb.on(QueryCommand).resolves({ Items: [{ PK: `PET#${PET}`, SK: `PDOC#${DOC}`, docId: DOC }] });
    await expect(listDocuments(SUB, query({ petId: PET }))).resolves.toMatchObject({
      items: [{ docId: DOC }],
    });
  });

  it('[FR-118] a PDOC# whose document is gone is skipped', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [{ PK: `PET#${PET}`, SK: `PDOC#${DOC2}`, docId: 'GONEGONEGONEGONEGONEGONEG' }],
    });
    await expect(listDocuments(SUB, query({ petId: PET }))).resolves.toEqual({ items: [] });
  });
});

describe('[FR-114] batch status for the upload polling (006-D)', () => {
  it('[FR-114] returns exactly the asked ids in order, omitting unknown ones, without any query', async () => {
    const page = await listDocuments(
      SUB,
      query({ ids: `${DOC2},0000000000000000000000000A,${DOC}` }),
    );
    expect(page.items.map((i) => i.docId)).toEqual([DOC2, DOC]);
    expect(queries()).toHaveLength(0);
  });
});
