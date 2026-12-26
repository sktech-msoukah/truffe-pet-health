// Tests of the document view (006-E; CL-10, CL-13, CL-26) [US-043] [FR-115] [FR-117] [NFR-010].
/* eslint-disable @typescript-eslint/no-unsafe-return -- asymmetric matchers and untyped mock inputs */
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { setDocumentsClock } from './clock.ts';
import {
  DOC,
  NOW,
  PET,
  PET2,
  REC,
  REC2,
  SUB,
  docItem,
  profile,
  recordItem,
  serve,
} from './test-helpers.ts';
import { documentConflict, getDocumentView } from './view.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});
beforeEach(() => {
  ddb.reset();
  h.sign.mockReset().mockResolvedValue('https://signed.example/thumb');
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  setDocumentsClock(() => NOW);
});

describe('[FR-117] document view and linked records', () => {
  it('[FR-117] lists the linked records of every pet with the 005 title, newest first (one query per pet, one batch)', async () => {
    serve(ddb, [
      profile(),
      docItem({ linkCount: 2, petIds: [PET, PET2] }),
      recordItem(REC, { date: '2026-03-01' }),
      recordItem(REC2, {
        PK: `PET#${PET2}`,
        petId: PET2,
        date: '2026-05-01',
        product: 'Bravecto',
        category: 'antiparasitic',
        type: 'tick',
        valences: undefined,
      }),
    ]);
    ddb
      .on(QueryCommand)
      .callsFake((input: { ExpressionAttributeValues: Record<string, string> }) => {
        const pk = input.ExpressionAttributeValues[':pk'];
        return {
          Items: [{ SK: `LINK#DOC#${DOC}#REC#${pk === `PET#${PET}` ? REC : REC2}` }],
        };
      });
    const view = await getDocumentView(SUB, DOC);
    expect(
      ddb
        .commandCalls(QueryCommand)
        .map((c) => c.args[0].input.ExpressionAttributeValues![':prefix']),
    ).toEqual([`LINK#DOC#${DOC}#REC#`, `LINK#DOC#${DOC}#REC#`]);
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(1);
    expect(view.linkedRecords).toHaveLength(2);
    expect(view.linkedRecords[0]).toMatchObject({
      petId: PET2,
      recordId: REC2,
      category: 'antiparasitic',
      date: '2026-05-01',
    });
    expect(view.linkedRecords[1]).toMatchObject({
      petId: PET,
      recordId: REC,
      category: 'vaccination',
      date: '2026-03-01',
    });
    expect(view.linkedRecords[1]!.title).toContain('Nobivac');
  });

  it('[FR-117] a document with no link (linkCount 0 or absent) reads no link item', async () => {
    serve(ddb, [profile(), docItem({ linkCount: undefined })]);
    const view = await getDocumentView(SUB, DOC);
    expect(view.linkedRecords).toEqual([]);
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
    expect(ddb.commandCalls(BatchGetCommand)).toHaveLength(0);
  });

  it('[FR-115] notes, page sizes and the thumbnail are part of the view', async () => {
    serve(ddb, [profile(), docItem({ notes: 'a\nb' })]);
    const view = await getDocumentView(SUB, DOC);
    expect(view).toMatchObject({
      docId: DOC,
      notes: 'a\nb',
      pageSizes: [
        [1200, 1600],
        [1200, 1600],
      ],
      thumbUrl: 'https://signed.example/thumb',
      version: 3,
    });
  });

  it('[FR-119] a rejected document shows its reason, no thumbnail and no linked records', async () => {
    serve(ddb, [profile(), docItem({ status: 'rejected', reason: 'corrupted', linkCount: 1 })]);
    const view = await getDocumentView(SUB, DOC);
    expect(view).toMatchObject({ status: 'rejected', reason: 'corrupted', linkedRecords: [] });
    expect(view.thumbUrl).toBeUndefined();
  });

  it('[NFR-010] a missing, foreign or expired document is 404', async () => {
    serve(ddb, []);
    await expect(getDocumentView(SUB, DOC)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    serve(ddb, [docItem({ status: 'rejected', expiresAt: Math.floor(NOW.getTime() / 1000) - 1 })]);
    await expect(getDocumentView(SUB, DOC)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[FR-213] the version conflict carries the stored document as details.current', async () => {
    serve(ddb, [profile()]);
    const error = await documentConflict(SUB, docItem({ version: 7 }));
    expect(error).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { docId: DOC, version: 7 } },
    });
  });
});
