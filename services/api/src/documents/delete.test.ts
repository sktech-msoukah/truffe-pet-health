// Tests of the document delete (006-N, resumable; T002 amendments) [US-043] [FR-118] [NFR-020] [NFR-034].
/* eslint-disable @typescript-eslint/no-unsafe-assignment -- asymmetric matchers and untyped mock inputs */
import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';

const h = vi.hoisted(() => ({ sign: vi.fn() }));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));

import { setDocumentsClock } from './clock.ts';
import { DELETE_BUDGET_MS, deleteDocument } from './delete.ts';
import {
  DOC,
  NOW,
  OTHER_SUB,
  PET,
  PET2,
  REC,
  SUB,
  canceled,
  conditionFailedError,
  docItem,
  profile,
  serve,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
afterEach(() => {
  expectAllCommandsSafe(ddb);
  setDocumentsClock(undefined);
});

const run = (expectedVersion?: number) => deleteDocument({ sub: SUB, docId: DOC, expectedVersion });
const txs = () => ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems!);
const steps = () =>
  ddb
    .commandCalls(UpdateCommand)
    .map((c) => c.args[0].input.ExpressionAttributeValues![':step'] as string);
const deletedKeys = () =>
  s3
    .commandCalls(DeleteObjectsCommand)
    .flatMap((c) => c.args[0].input.Delete!.Objects!.map((o) => o.Key!));
const OK = { code: 'None' };
const FAIL = (item?: Record<string, unknown>) => ({
  code: 'ConditionalCheckFailed',
  ...(item && { item }),
});

beforeEach(() => {
  ddb.reset();
  s3.reset();
  h.sign.mockReset().mockResolvedValue('https://signed.example/t');
  setTransactSleep(() => Promise.resolve());
  setDocumentsClock(() => NOW);
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  serve(ddb, [profile(), docItem()]);
  ddb.on(TransactWriteCommand).resolves({});
  ddb.on(UpdateCommand).resolves({});
  ddb.on(DeleteCommand).resolves({});
  ddb.on(QueryCommand).resolves({ Items: [] });
  s3.on(DeleteObjectsCommand).resolves({});
});

describe('[FR-118] delete of an available document (4 steps)', () => {
  it('[FR-118] step 1 marks deleting (version and status guard, TTL removed) and deletes the PDOC# in the same transaction', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET, PET2] })]);
    await run(3);
    const first = txs()[0]!;
    expect(first[0]!.Update).toMatchObject({
      ConditionExpression:
        'attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status = :available',
      ExpressionAttributeValues: expect.objectContaining({
        ':deleting': 'deleting',
        ':links': 'links',
        ':v': 3,
      }),
    });
    expect(first[0]!.Update!.UpdateExpression).toContain('REMOVE #expiresAt');
    expect(first.slice(1).map((i) => i.Delete!.Key)).toEqual([
      { PK: `PET#${PET}`, SK: `PDOC#${DOC}` },
      { PK: `PET#${PET2}`, SK: `PDOC#${DOC}` },
    ]);
  });

  it('[NFR-020] [CL-29] step 1 sets the DOCDELETE GSI2 keys in the same update', async () => {
    serve(ddb, [profile(), docItem({ petIds: [PET] })]);
    await run(3);
    const update = txs()[0]![0]!.Update!;
    expect(update.UpdateExpression).toContain('#g2pk = :g2pk');
    expect(update.ExpressionAttributeValues).toMatchObject({
      ':g2pk': 'DOCDELETE',
      ':g2sk': `${NOW.toISOString()}#${SUB}#${DOC}`,
    });
    expect(update.ExpressionAttributeNames).toMatchObject({ '#g2pk': 'GSI2PK', '#g2sk': 'GSI2SK' });
  });

  it('[FR-118] then the links, the S3 objects (staging included), and the final transaction releases size and count', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ SK: `LINK#DOC#${DOC}#REC#${REC}` }] });
    await run(3);
    const all = txs();
    expect(all).toHaveLength(3);
    expect(all[1]).toHaveLength(3); // pair delete x2 + REC counter, document counter left alone
    expect(steps()).toEqual(['objects', 'item']);
    expect(deletedKeys()).toContain(`uploads/${SUB}/docs/${DOC}`);
    expect(deletedKeys()).toContain(`vault/${SUB}/${DOC}/original`);
    expect(deletedKeys()).toContain(`vault/${SUB}/${DOC}/thumb.webp`);
    expect(deletedKeys().filter((k) => k.includes('/pages/'))).toHaveLength(2);
    const last = all[2]!;
    expect(last[0]!.Delete).toMatchObject({ Key: { PK: `USER#${SUB}`, SK: `DOC#${DOC}` } });
    expect(last[0]!.Delete!.ConditionExpression).toContain('#status = :deleting');
    expect(last[1]!.Update).toMatchObject({
      Key: { PK: `USER#${SUB}`, SK: 'COUNTERS' },
      ExpressionAttributeValues: expect.objectContaining({
        ':bytes': -1500,
        ':docs': -1,
        ':et': 'UserCounters',
      }),
    });
  });

  it('[FR-118] If-Match is required for an available document, a stale one is 409 with the current document', async () => {
    await expect(run()).rejects.toMatchObject({
      details: { issues: [{ path: ['header', 'If-Match'], code: 'required' }] },
    });
    await expect(run(2)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 3 } },
    });
    expect(txs()).toHaveLength(0);
  });

  it('[NFR-034] a step-1 cancellation that is not a condition failure is rethrown, not a 404', async () => {
    const err = canceled([{ code: 'ValidationError' }, OK]);
    ddb.on(TransactWriteCommand).rejects(err);
    await expect(run(3)).rejects.toBe(err);
  });

  it('[NFR-034] a version lost in the step-1 transaction is a 409 with the stored item', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([FAIL(docItem({ version: 4 })), OK]));
    await expect(run(3)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('[NFR-034] the final transaction cancelled because the item is gone writes nothing and succeeds (usage released once)', async () => {
    ddb
      .on(TransactWriteCommand)
      .resolvesOnce({})
      .rejects(canceled([FAIL(), OK]));
    await expect(run(3)).resolves.toBeUndefined();
  });
});

describe('[FR-118] interrupted deletes resume (CL-11)', () => {
  it.each([
    ['links', ['objects', 'item'], 1],
    ['objects', ['item'], 1],
    ['item', [], 1],
  ])(
    '[FR-118] a deleting document at step %s resumes there, needs no If-Match',
    async (step, expected, finals) => {
      serve(ddb, [profile(), docItem({ status: 'deleting', deleteStep: step })]);
      await run();
      expect(steps()).toEqual(expected);
      expect(txs().filter((t) => t[0]!.Delete?.Key?.SK === `DOC#${DOC}`)).toHaveLength(finals);
      if (step === 'item') expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    },
  );

  it('[FR-118] an S3 failure leaves the step unfinished (the error surfaces, a retry resumes)', async () => {
    serve(ddb, [profile(), docItem({ status: 'deleting', deleteStep: 'objects' })]);
    s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'k', Code: 'InternalError' }] });
    await expect(run()).rejects.toThrow();
    expect(steps()).toEqual([]);
    expect(txs()).toHaveLength(0);
  });

  it('[FR-118] the budget (20 s) stops new steps with 503 SERVICE_UNAVAILABLE and retry-after 2', async () => {
    serve(ddb, [profile(), docItem({ status: 'deleting', deleteStep: 'objects' })]);
    let t = NOW.getTime();
    setDocumentsClock(() => new Date((t += DELETE_BUDGET_MS)));
    await expect(run()).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      details: { retryAfter: 2 },
    });
    expect(s3.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it('[FR-118] a delete racing a delete: the second one finds deleting and resumes', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejectsOnce(
        canceled([FAIL(docItem({ status: 'deleting', deleteStep: 'links', version: 4 }))]),
      )
      .resolves({});
    await expect(run(3)).resolves.toBeUndefined();
  });
});

describe('[FR-118] documents that never became available', () => {
  it.each(['pending_upload', 'rejected'])(
    '[FR-118] a %s document is deleted at once (one DeleteItem, S3 leftovers best effort)',
    async (status) => {
      serve(ddb, [profile(), docItem({ status, pages: undefined, sizeBytes: undefined })]);
      await run(3);
      const del = ddb.commandCalls(DeleteCommand)[0]!.args[0].input;
      expect(del.ConditionExpression).toContain('#status IN (:pending, :rejected)');
      expect(txs()).toHaveLength(0);
      expect(deletedKeys()).toHaveLength(3 + 20);
    },
  );

  it('[FR-118] a failed S3 clean-up does not fail the delete', async () => {
    serve(ddb, [profile(), docItem({ status: 'rejected' })]);
    s3.on(DeleteObjectsCommand).rejects(new Error('down'));
    await expect(run(3)).resolves.toBeUndefined();
  });

  it('[FR-118] a fresh processing document is 409 document_not_available, a processing_failed one is deleted', async () => {
    const fresh = new Date(NOW.getTime() - 60_000).toISOString();
    serve(ddb, [profile(), docItem({ status: 'processing', processingStartedAt: fresh })]);
    await expect(run(3)).rejects.toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'document_not_available' },
    });
    const stale = new Date(NOW.getTime() - 16 * 60_000).toISOString();
    serve(ddb, [profile(), docItem({ status: 'processing', processingStartedAt: stale })]);
    await run(3);
    const del = ddb.commandCalls(DeleteCommand)[0]!.args[0].input;
    expect(del.ConditionExpression).toContain('#started < :failedBefore');
  });

  it('[FR-118] a status or version lost at once is mapped (404 / 409)', async () => {
    serve(ddb, [profile(), docItem({ status: 'rejected' })]);
    ddb
      .on(DeleteCommand)
      .rejects(conditionFailedError(docItem({ status: 'rejected', version: 4 })));
    await expect(run(3)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    ddb.on(DeleteCommand).rejects(conditionFailedError(docItem({ ownerId: OTHER_SUB })));
    await expect(run(3)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('[NFR-010] a document of another account or a missing one is 404', async () => {
    serve(ddb, [profile()]);
    await expect(run(3)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
