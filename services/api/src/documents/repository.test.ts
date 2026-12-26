// Tests of the document repository (data-model 006-A to 006-H, T002 amendments) [FR-114] [FR-115] [FR-119] [FR-120] [NFR-034].
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import { NotFoundError } from '../platform/errors.ts';
import { conditionFailedError, DOC, DOC2, NOW, PET, SUB, docItem, serve } from './test-helpers.ts';
import {
  allDocumentKeys,
  batchGetDocuments,
  buildLinkItems,
  buildPendingDocument,
  buildPetDocumentLinkItem,
  countersUpdateItem,
  displayState,
  getDocumentItem,
  getOwnedDocument,
  queryLsi1Page,
  readStorageUsedBytes,
  rejectDocument,
  startProcessing,
} from './repository.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
});

describe('[FR-114] keys and item builders', () => {
  it('[FR-118] lists every S3 key of a document, staging included (20 renditions when the page count is unknown)', () => {
    const all = allDocumentKeys(SUB, DOC);
    expect(all).toHaveLength(3 + 20);
    expect(all[0]).toBe(`uploads/${SUB}/docs/${DOC}`);
    expect(all).toContain(`vault/${SUB}/${DOC}/original`);
    expect(all).toContain(`vault/${SUB}/${DOC}/pages/20.webp`);
    expect(allDocumentKeys(SUB, DOC, 2)).toHaveLength(5);
  });

  it('[FR-114] a pending document carries its LSI1 key, the owner local date, a 1-day TTL and version 1', () => {
    const item = buildPendingDocument({
      sub: SUB,
      docId: DOC,
      title: 'Permis',
      docType: 'official_proof',
      petIds: [PET],
      declaredMime: 'application/pdf',
      declaredSize: 1000,
      createdLocalDate: '2026-12-26',
      now: NOW,
    });
    expect(item).toMatchObject({
      PK: `USER#${SUB}`,
      SK: `DOC#${DOC}`,
      LSI1SK: `DOC#2026-12-26#${DOC}`,
      sortDate: '2026-12-26',
      createdLocalDate: '2026-12-26',
      status: 'pending_upload',
      expiresAt: Math.floor(NOW.getTime() / 1000) + 86_400,
      version: 1,
      linkCount: 0,
    });
    expect(item).not.toHaveProperty('docDate');
  });

  it('[FR-115] a document date drives sortDate and LSI1SK', () => {
    const item = buildPendingDocument({
      sub: SUB,
      docId: DOC,
      title: 't',
      docType: 'other',
      docDate: '2026-03-14',
      petIds: [],
      declaredMime: 'image/png',
      declaredSize: 10,
      createdLocalDate: '2026-12-26',
      now: NOW,
    });
    expect(item.sortDate).toBe('2026-03-14');
    expect(item.LSI1SK).toBe(`DOC#2026-03-14#${DOC}`);
  });

  it('[FR-115] the PDOC copy has its own LSI1SK and the denormalised list fields (T002 F-03)', () => {
    expect(buildPetDocumentLinkItem(docItem(), PET)).toEqual({
      PK: `PET#${PET}`,
      SK: `PDOC#${DOC}`,
      LSI1SK: `PDOC#2026-03-14#${DOC}`,
      entityType: 'PetDocumentLink',
      ownerId: SUB,
      docId: DOC,
      title: 'Attestation',
      docType: 'insurance_certificate',
      docDate: '2026-03-14',
      sortDate: '2026-03-14',
      mime: 'image/jpeg',
      pages: 2,
      thumbKey: `vault/${SUB}/${DOC}/thumb.webp`,
    });
  });

  it('[FR-117] link items come as the pair `LINK#REC#..#DOC#..` and its mirror', () => {
    const [a, b] = buildLinkItems({
      sub: SUB,
      petId: PET,
      recordId: 'R',
      docId: 'D',
      linkedAt: 'x',
    });
    expect(a.SK).toBe('LINK#REC#R#DOC#D');
    expect(b.SK).toBe('LINK#DOC#D#REC#R');
    expect(a).toMatchObject({ entityType: 'RecordDocumentLink', ownerId: SUB, linkedAt: 'x' });
  });

  it('[FR-120] the counters update sets entityType if_not_exists and adds both counters', () => {
    const { Update } = countersUpdateItem({ sub: SUB, bytes: -1500, documents: -1 });
    expect(Update!.UpdateExpression).toBe(
      'SET #et = if_not_exists(#et, :et) ADD #used :bytes, #docs :docs',
    );
    expect(Update!.ExpressionAttributeValues).toMatchObject({
      ':et': 'UserCounters',
      ':bytes': -1500,
      ':docs': -1,
    });
    expect(Update!.ConditionExpression).toBeUndefined();
    const commit = countersUpdateItem({ sub: SUB, bytes: 10, documents: 1, maxBefore: 90 }).Update!;
    expect(commit.ConditionExpression).toBe('attribute_not_exists(#used) OR #used <= :maxBefore');
  });
});

describe('[FR-114] reads apply isExpired and ownership (T002)', () => {
  it('[FR-114] an expired pending item is absent (TTL deletion is lazy)', async () => {
    const past = Math.floor(NOW.getTime() / 1000) - 10;
    serve(ddb, [docItem({ status: 'pending_upload', expiresAt: past })]);
    await expect(getDocumentItem(SUB, DOC, { now: NOW })).resolves.toBeUndefined();
    await expect(getOwnedDocument(SUB, DOC, { now: NOW })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('[FR-114] a non-expired item is returned with a strongly consistent read', async () => {
    serve(ddb, [docItem()]);
    expect((await getOwnedDocument(SUB, DOC, { now: NOW })).docId).toBe(DOC);
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
  });

  it('[NFR-010] an item of another owner is never returned', async () => {
    serve(ddb, [docItem({ ownerId: 'someone-else' })]);
    await expect(getDocumentItem(SUB, DOC)).resolves.toBeUndefined();
  });

  it('[FR-114] batch get keeps the order asked and omits unknown and expired ids', async () => {
    const past = Math.floor(NOW.getTime() / 1000) - 10;
    serve(ddb, [
      docItem(),
      docItem({ SK: `DOC#${DOC2}`, docId: DOC2, expiresAt: past, status: 'rejected' }),
    ]);
    const out = await batchGetDocuments(SUB, [DOC2, 'UNKNOWNUNKNOWNUNKNOWNUNKNOW', DOC], {
      now: NOW,
    });
    expect(out.map((d) => d.docId)).toEqual([DOC]);
    expect(
      ddb.commandCalls(BatchGetCommand)[0]!.args[0].input.RequestItems!.main!.ConsistentRead,
    ).toBe(false);
  });

  it('[FR-120] usage reads the counter through a placeholder', async () => {
    ddb.on(GetCommand).resolves({ Item: { storageBytesUsed: 700 } });
    await expect(readStorageUsedBytes(SUB)).resolves.toBe(700);
    ddb.on(GetCommand).resolves({});
    await expect(readStorageUsedBytes(SUB)).resolves.toBe(0);
  });
});

describe('[FR-115] derived processing_failed', () => {
  it('[FR-119] a processing item older than 15 minutes reads rejected processing_failed, a fresh one stays processing', () => {
    const started = new Date(NOW.getTime() - 16 * 60_000).toISOString();
    expect(
      displayState({ status: 'processing', processingStartedAt: started }, NOW.getTime()),
    ).toEqual({
      status: 'rejected',
      reason: 'processing_failed',
    });
    const fresh = new Date(NOW.getTime() - 60_000).toISOString();
    expect(
      displayState({ status: 'processing', processingStartedAt: fresh }, NOW.getTime()),
    ).toEqual({
      status: 'processing',
    });
  });
});

describe('[FR-115] LSI1 page (006-B, 006-C)', () => {
  const row = (n: number, docType = 'other'): Record<string, unknown> => ({
    PK: `USER#${SUB}`,
    SK: `DOC#${n}`,
    LSI1SK: `DOC#2026-01-${String(n).padStart(2, '0')}#${n}`,
    docType,
  });

  it('[FR-115] queries LSI1 newest first with placeholders and a docType filter', async () => {
    ddb.on(QueryCommand).resolves({ Items: [row(3, 'invoice')] });
    await queryLsi1Page({
      partition: `USER#${SUB}`,
      prefix: 'DOC#',
      types: ['invoice', 'other'],
      limit: 5,
    });
    const input = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(input).toMatchObject({
      IndexName: 'LSI1',
      ScanIndexForward: false,
      Limit: 5,
      KeyConditionExpression: '#pk = :pk AND begins_with(#lsi, :prefix)',
      FilterExpression: '#docType IN (:t0, :t1)',
    });
  });

  it('[FR-115] a filter that leaves the page short makes at most 2 calls and carries the last key', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [row(9)], LastEvaluatedKey: { PK: 'p', SK: 's1' } })
      .resolvesOnce({ Items: [row(8)], LastEvaluatedKey: { PK: 'p', SK: 's2' } })
      .resolves({ Items: [row(7)] });
    const page = await queryLsi1Page({
      partition: 'p',
      prefix: 'DOC#',
      types: ['other'],
      limit: 5,
    });
    expect(page.items).toHaveLength(2);
    expect(page.lastKey).toEqual({ PK: 'p', SK: 's2' });
    expect(ddb.commandCalls(QueryCommand)).toHaveLength(2);
    expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.ExclusiveStartKey).toEqual({
      PK: 'p',
      SK: 's1',
    });
  });

  it('[FR-115] a page cut by the limit continues after the last returned item', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [row(9)], LastEvaluatedKey: { PK: 'p', SK: 'a' } })
      .resolves({ Items: [row(8), row(7)], LastEvaluatedKey: { PK: 'p', SK: 'b' } });
    const page = await queryLsi1Page({
      partition: 'p',
      prefix: 'DOC#',
      types: ['other'],
      limit: 2,
    });
    expect(page.items.map((i) => i.SK)).toEqual(['DOC#9', 'DOC#8']);
    expect(page.lastKey).toEqual({ PK: `USER#${SUB}`, SK: 'DOC#8', LSI1SK: 'DOC#2026-01-08#8' });
  });

  it('[FR-114] the keep predicate drops expired items before they are counted', async () => {
    ddb.on(QueryCommand).resolves({ Items: [row(3), row(2)] });
    const page = await queryLsi1Page({
      partition: 'p',
      prefix: 'DOC#',
      limit: 5,
      keep: (item) => item.SK !== 'DOC#3',
    });
    expect(page.items.map((i) => i.SK)).toEqual(['DOC#2']);
  });
});

describe('[FR-119] processor steps (006-F, 006-H)', () => {
  it('[FR-119] start: pending to processing, or a takeover of a stale processing, with ALL_OLD on failure', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: docItem({ status: 'processing' }) });
    const out = await startProcessing(SUB, DOC, NOW);
    expect(out.outcome).toBe('started');
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.ConditionExpression).toContain(
      '#status = :pending OR (#status = :processing AND #started < :stale)',
    );
    expect(input.ExpressionAttributeValues![':stale']).toBe(
      new Date(NOW.getTime() - 150_000).toISOString(),
    );
    expect(input.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
  });

  it('[FR-119] start: a fresh processing item (or an available one) comes back as current', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError(docItem({ status: 'available' })));
    const out = await startProcessing(SUB, DOC, NOW);
    expect(out).toMatchObject({ outcome: 'not_started', current: { status: 'available' } });
  });

  it('[FR-119] reject writes reason, rejectedAt and the 7-day TTL under #status = processing', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: docItem({ status: 'rejected' }) });
    await rejectDocument(SUB, DOC, 'infected', NOW);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':reason': 'infected',
      ':now': NOW.toISOString(),
      ':expires': Math.floor(NOW.getTime() / 1000) + 7 * 86_400,
    });
    expect(input.ConditionExpression).toContain('#status = :processing');
  });

  it('[FR-119] reject: a document no longer processing is reported, not overwritten', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError(docItem({ status: 'rejected' })));
    await expect(rejectDocument(SUB, DOC, 'corrupted', NOW)).resolves.toMatchObject({
      outcome: 'not_rejected',
    });
  });
});
