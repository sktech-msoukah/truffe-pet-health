// Tests of the imports repository (data-model 007 v1.1, T002 amendments, steps 1 to 12) [FR-123] [FR-126] [FR-133] [FR-134]
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- untyped transaction items and mock inputs */
// [FR-145] [NFR-010] [NFR-034].
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import { NotFoundError, ServiceUnavailableError } from '../platform/errors.ts';
import { canceled, conditionFailedError, OTHER_SUB, SUB } from '../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  addSpend,
  batchWriteSequential,
  beginDiscard,
  buildImportFile,
  buildImportMeta,
  canonicalRequestHash,
  claimFileForPreparation,
  claimProposalForConfirm,
  claimRun,
  completeDiscard,
  completeFilePreparation,
  completeProposalForConfirm,
  createImport,
  deleteImportChildren,
  dynamoItemSize,
  finaliseImport,
  abortConfirm,
  failStaleFile,
  finishConfirm,
  findMissingUploads,
  getImportDetail,
  getOwnedImport,
  getSpend,
  importFileS3Keys,
  listImports,
  patchImportMeta,
  putPageResult,
  queryProposals,
  readRunState,
  recordProgress,
  releaseForContinuation,
  replaceProposals,
  resetFailedPages,
  retryImport,
  runIsCurrent,
  setBatchWriteHooks,
  startConfirm,
  storableGroups,
  submitImport,
  updateProposal,
} from './repository.ts';

const ddb = mockClient(DynamoDBDocumentClient);
afterEach(() => expectAllCommandsSafe(ddb));

const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const F1 = '9Z8Y7X6W5V4T3S2R1Q0P9N8M7K';
const F2 = '7K2M3N4P5Q6R7S8T9V0W1X2Y3Z';
const NOW = new Date('2026-12-26T09:00:00.000Z');
const NOW_S = Math.floor(NOW.getTime() / 1000);
const DAY = 86_400;
const requestId = 'req-1';

beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  process.env.DOCUMENTS_BUCKET = 'docs';
  setTransactSleep(() => Promise.resolve());
  setBatchWriteHooks({ sleep: () => Promise.resolve(), random: () => 1 });
});

const metaItem = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...buildImportMeta({
    sub: SUB,
    importId: IMPORT,
    target: { kind: 'new_pet' },
    keepOriginals: true,
    fileCount: 2,
    filesPending: 2,
    requestHash: 'h1',
    now: NOW,
  }),
  ...over,
});
const fileItem = (id = F1, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...buildImportFile({
    importId: IMPORT,
    fileId: id,
    index: 0,
    source: 'upload',
    declaredMime: 'image/png',
    declaredSize: 1000,
    now: NOW,
  }),
  ...over,
});

const txItems = (n = 0): Record<string, any>[] =>
  (ddb.commandCalls(TransactWriteCommand)[n]?.args[0].input.TransactItems ?? []) as Record<
    string,
    any
  >[];
const lastUpdate = (): Record<string, any> =>
  ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input as Record<string, any>;

describe('[FR-123] builders', () => {
  it('[FR-134] a draft META has version 1, a 1-day TTL, the GSI1 key and no stored group label', () => {
    expect(metaItem()).toMatchObject({
      PK: `IMPORT#${IMPORT}`,
      SK: 'META',
      GSI1PK: `USER#${SUB}`,
      GSI1SK: `IMPORT#${NOW.toISOString()}#${IMPORT}`,
      status: 'draft',
      version: 1,
      expiresAt: NOW_S + DAY,
      filesPending: 2,
    });
    expect(storableGroups([{ groupId: 'g1', label: 'Pet 1', identity: {} }])).toEqual([
      { groupId: 'g1', identity: {} },
    ]);
  });

  it('[FR-123] an upload file starts uploading and a vault file starts queued', () => {
    expect(fileItem()).toMatchObject({
      SK: `FILE#${F1}`,
      status: 'uploading',
      expiresAt: NOW_S + DAY,
    });
    expect(
      buildImportFile({
        importId: IMPORT,
        fileId: F2,
        index: 1,
        source: 'vault',
        docId: 'd',
        now: NOW,
      }),
    ).toMatchObject({ status: 'queued', source: 'vault' });
  });

  it('[NFR-034] the request hash does not depend on key order', () => {
    expect(canonicalRequestHash({ a: 1, b: { c: 2, d: 3 } })).toBe(
      canonicalRequestHash({ b: { d: 3, c: 2 }, a: 1 }),
    );
    expect(canonicalRequestHash({ a: 1 })).not.toBe(canonicalRequestHash({ a: 2 }));
  });

  it('[NFR-034] the item size counts names and values (multi-byte text weighs more)', () => {
    expect(dynamoItemSize({ ab: 'xyz' })).toBe(5);
    expect(dynamoItemSize({ a: 'é' })).toBe(3);
    expect(dynamoItemSize({ a: [1, 'x'] })).toBeGreaterThan(dynamoItemSize({ a: [] }));
  });
});

describe('[FR-123] reads', () => {
  it('[FR-134] an expired META and another owner read as missing (404)', async () => {
    ddb.on(GetCommand).resolves({ Item: metaItem({ expiresAt: NOW_S - 1 }) });
    await expect(getOwnedImport(SUB, IMPORT, { now: NOW })).rejects.toBeInstanceOf(NotFoundError);
    ddb.on(GetCommand).resolves({ Item: metaItem() });
    await expect(getOwnedImport(OTHER_SUB, IMPORT, { now: NOW })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(getOwnedImport(SUB, IMPORT, { now: NOW })).resolves.toMatchObject({
      status: 'draft',
    });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
  });

  it('[FR-123] the detail is one consistent query FILE# to META', async () => {
    ddb.on(QueryCommand).resolves({ Items: [fileItem(F1), fileItem(F2), metaItem()] });
    const detail = await getImportDetail(SUB, IMPORT, { now: NOW });
    expect(detail?.files).toHaveLength(2);
    expect(detail?.meta.SK).toBe('META');
    const input = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(input.KeyConditionExpression).toContain('BETWEEN');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':from': 'FILE#', ':to': 'META' });
    expect(input.ConsistentRead).toBe(true);
    ddb.on(QueryCommand).resolves({ Items: [fileItem(F1), metaItem()] });
    expect(await getImportDetail(OTHER_SUB, IMPORT, { now: NOW })).toBeUndefined();
  });

  it('[FR-133] the proposal read loops on LastEvaluatedKey and drops expired items', async () => {
    ddb
      .on(QueryCommand)
      .resolvesOnce({ Items: [{ SK: 'PROP#g1#a#1' }], LastEvaluatedKey: { PK: 'x', SK: 'y' } })
      .resolvesOnce({
        Items: [{ SK: 'PROP#g1#a#2', expiresAt: NOW_S - 5 }, { SK: 'PROP#g1#a#3' }],
      });
    const items = await queryProposals(IMPORT, { now: NOW });
    expect(items.map((i) => i.SK)).toEqual(['PROP#g1#a#1', 'PROP#g1#a#3']);
    expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.ExclusiveStartKey).toEqual({
      PK: 'x',
      SK: 'y',
    });
  });

  it('[FR-126] the list queries GSI1 IMPORT# newest first and hides expired imports', async () => {
    ddb.on(QueryCommand).resolves({ Items: [metaItem(), metaItem({ expiresAt: NOW_S - 1 })] });
    const page = await listImports(SUB, { limit: 20, now: NOW });
    expect(page.items).toHaveLength(1);
    const input = ddb.commandCalls(QueryCommand)[0]!.args[0].input;
    expect(input).toMatchObject({ IndexName: 'GSI1', ScanIndexForward: false, Limit: 20 });
    expect(input.ExpressionAttributeValues).toMatchObject({
      ':pk': `USER#${SUB}`,
      ':prefix': 'IMPORT#',
    });
  });
});

describe('[FR-123] create (step 1)', () => {
  // createImport reads the wall clock for the expiry check; pin it so fixtures stay valid.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('[FR-123] one transaction of META + files, each guarded by attribute_not_exists', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const files = Array.from({ length: 10 }, (_, i) =>
      fileItem(i === 0 ? F1 : `9Z8Y7X6W5V4T3S2R1Q0P9N8M${String(i).padStart(2, '0')}`),
    );
    const out = await createImport({ meta: metaItem(), files });
    expect(out.outcome).toBe('created');
    expect(txItems()).toHaveLength(11);
    expect(txItems()[0]!.Put.ConditionExpression).toBe('attribute_not_exists(PK)');
    expect(txItems()[0]!.Put.ReturnValuesOnConditionCheckFailure).toBe('ALL_OLD');
  });

  it('[FR-214] a replay with the same hash answers the stored import', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed', item: metaItem() }, { code: 'None' }]));
    ddb.on(QueryCommand).resolves({ Items: [fileItem(F1), metaItem({ status: 'queued' })] });
    const out = await createImport({ meta: metaItem(), files: [fileItem(F1)] });
    expect(out).toMatchObject({ outcome: 'replay', meta: { status: 'queued' } });
  });

  it('[FR-214] the same key with another body, or an expired META, is idempotency_key_reused', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: metaItem({ requestHash: 'other' }) },
          { code: 'None' },
        ]),
      );
    expect(await createImport({ meta: metaItem(), files: [fileItem()] })).toEqual({
      outcome: 'key_reused',
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: metaItem({ expiresAt: 1 }) },
          { code: 'None' },
        ]),
      );
    expect(await createImport({ meta: metaItem(), files: [fileItem()] })).toEqual({
      outcome: 'key_reused',
    });
  });

  it('[NFR-034] another owner reads as not found', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: metaItem({ ownerId: OTHER_SUB }) },
          { code: 'None' },
        ]),
      );
    await expect(createImport({ meta: metaItem(), files: [fileItem()] })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('[FR-123] more than 10 files is refused before any write', async () => {
    await expect(
      createImport({ meta: metaItem(), files: Array.from({ length: 11 }, () => fileItem()) }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});

describe('[FR-126] submit (step 2, 007-P)', () => {
  const base = {
    sub: SUB,
    importId: IMPORT,
    meta: metaItem(),
    files: [fileItem(F1), fileItem(F2)],
    expectedVersion: 1,
    missingFileIds: [] as string[],
    pins: {
      processor: 'fake',
      modelId: 'eu.amazon.nova-lite-v1:0',
      configVersion: 'c',
      promptVersion: 'p1',
    },
    quotaMonth: '2026-12',
    monthlyLimit: 5,
    now: NOW,
  };

  it('[FR-126] META to queued with the pins, 30-day TTL, quota reserve under the limit and the FILE# TTLs', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await submitImport(base)).toEqual({ outcome: 'submitted', status: 'queued' });
    const [meta, quota, f1, f2] = txItems();
    expect(txItems()).toHaveLength(4);
    expect(meta!.Update.ConditionExpression).toContain('#version = :v');
    expect(meta!.Update.UpdateExpression).toContain(
      'ADD #filesPending :minusMissing, #version :one',
    );
    expect(meta!.Update.ExpressionAttributeValues[':exp']).toBe(NOW_S + 30 * DAY);
    expect(Object.values(meta!.Update.ExpressionAttributeValues)).toContain(
      'eu.amazon.nova-lite-v1:0',
    );
    expect(quota!.Update.ConditionExpression).toBe(
      'attribute_not_exists(#counted) OR #counted < :limit',
    );
    expect(quota!.Update.Key).toEqual({ PK: `USER#${SUB}`, SK: 'QUOTA#2026-12' });
    expect(f1!.Update.ExpressionAttributeValues[':exp']).toBe(NOW_S + 30 * DAY);
    expect(f2!.Update.Key.SK).toBe(`FILE#${F2}`);
  });

  it('[FR-126] a missing upload fails its FILE# in the same transaction and decrements filesPending', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await submitImport({ ...base, missingFileIds: [F2] });
    const items = txItems();
    expect(items[0]!.Update.ExpressionAttributeValues[':minusMissing']).toBe(-1);
    expect(items[3]!.Update.UpdateExpression).toContain('#status = :failed');
    expect(items[3]!.Update.ConditionExpression).toContain('#status = :uploading');
    expect(items[2]!.Update.UpdateExpression).toBe('SET #expiresAt = :exp');
  });

  it('[FR-126] every upload missing ends the import failed upload_missing with no reservation', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await submitImport({ ...base, missingFileIds: [F1, F2] })).toEqual({
      outcome: 'submitted',
      status: 'failed',
    });
    const items = txItems();
    expect(items).toHaveLength(3);
    expect(items[0]!.Update.ExpressionAttributeValues[':reason']).toBe('upload_missing');
    expect(items.some((i) => String(i.Update.Key.SK).startsWith('QUOTA#'))).toBe(false);
  });

  it('[NFR-010] a full month is quota_exceeded with the clamped usage', async () => {
    ddb.on(TransactWriteCommand).rejects(
      canceled([
        { code: 'None' },
        {
          code: 'ConditionalCheckFailed',
          item: { importsCounted: 5, importsCommitted: 4, pages: 9 },
        },
        { code: 'None' },
        { code: 'None' },
      ]),
    );
    expect(await submitImport(base)).toEqual({
      outcome: 'quota_exceeded',
      usage: { importsCounted: 5, importsCommitted: 4, pages: 9 },
    });
  });

  it('[FR-126] a stale version is version_conflict and a non-draft status is not_draft', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: metaItem({ version: 3 }) },
          { code: 'None' },
        ]),
      );
    expect(await submitImport(base)).toMatchObject({ outcome: 'version_conflict' });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: metaItem({ status: 'queued' }) },
          { code: 'None' },
        ]),
      );
    expect(await submitImport(base)).toMatchObject({ outcome: 'not_draft' });
  });

  it('[FR-126] a file that left uploading meanwhile asks for a new listing', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'None' },
          { code: 'None' },
          { code: 'None' },
          { code: 'ConditionalCheckFailed' },
        ]),
      );
    expect(await submitImport({ ...base, missingFileIds: [F2] })).toEqual({
      outcome: 'files_changed',
    });
  });

  it('[FR-126] the staging listing is one prefix query and returns the uploads with no object', async () => {
    const send = vi.fn().mockResolvedValue({
      Contents: [{ Key: `uploads/${SUB}/imports/${IMPORT}/${F1}` }],
    });
    const missing = await findMissingUploads(
      SUB,
      IMPORT,
      [fileItem(F1), fileItem(F2), fileItem(F2, { status: 'checking' })],
      { send },
    );
    expect(missing).toEqual([F2]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0].input.Prefix).toBe(`uploads/${SUB}/imports/${IMPORT}/`);
    expect(
      await findMissingUploads(SUB, IMPORT, [fileItem(F1, { status: 'checking' })], {
        send,
      }),
    ).toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('[FR-123] preparation (step 3)', () => {
  it('[FR-123] claims uploading to checking with the staging version, or reports the current item', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: fileItem(F1, { status: 'checking' }) });
    expect(
      await claimFileForPreparation({
        importId: IMPORT,
        fileId: F1,
        stagingVersionId: 'v1',
        now: NOW,
      }),
    ).toMatchObject({ outcome: 'claimed' });
    ddb.on(UpdateCommand).rejects(conditionFailedError(fileItem(F1, { status: 'queued' })));
    expect(
      await claimFileForPreparation({
        importId: IMPORT,
        fileId: F1,
        stagingVersionId: 'v1',
        now: NOW,
      }),
    ).toMatchObject({ outcome: 'not_claimed', current: { status: 'queued' } });
  });

  it('[FR-123] the FILE# update is fenced and the META update never bumps the version', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(
      await completeFilePreparation({
        sub: SUB,
        importId: IMPORT,
        fileId: F1,
        stagingVersionId: 'v1',
        attributes: { status: 'queued', pages: 2, mime: 'image/png' },
        pageCount: 2,
      }),
    ).toEqual({ outcome: 'prepared' });
    const [file, meta] = txItems();
    expect(file!.Update.ConditionExpression).toBe('#fstatus = :checking AND #fver = :ver');
    expect(meta!.Update.UpdateExpression).toBe('ADD #filesPending :minusOne, #pageCount :n');
    expect(meta!.Update.ConditionExpression).toContain('#status IN (:draft, :queued)');
    expect(meta!.Update.UpdateExpression).not.toContain('version');
  });

  it('[FR-123] a TransactionConflict is retried up to 3 attempts, then rethrown', async () => {
    const input = {
      sub: SUB,
      importId: IMPORT,
      fileId: F1,
      stagingVersionId: 'v1',
      attributes: { status: 'queued' },
      pageCount: 1,
    };
    const conflict = canceled([{ code: 'TransactionConflict' }, { code: 'None' }]);
    ddb.on(TransactWriteCommand).rejectsOnce(conflict).rejectsOnce(conflict).resolves({});
    expect(await completeFilePreparation(input)).toEqual({ outcome: 'prepared' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
    ddb.reset();
    ddb.on(TransactWriteCommand).rejects(conflict);
    await expect(completeFilePreparation(input)).rejects.toBeDefined();
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
  });

  it('[FR-123] a discarded import is gone and a taken-over file is fenced', async () => {
    const input = {
      sub: SUB,
      importId: IMPORT,
      fileId: F1,
      stagingVersionId: 'v1',
      attributes: { status: 'queued' },
      pageCount: 1,
    };
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed' }]));
    expect(await completeFilePreparation(input)).toEqual({ outcome: 'gone' });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: fileItem(F1, { status: 'queued' }) },
          { code: 'None' },
        ]),
      );
    expect(await completeFilePreparation(input)).toMatchObject({
      outcome: 'fenced',
      current: { status: 'queued' },
    });
  });

  it('[NFR-034] an attribute outside the whitelist is refused', async () => {
    await expect(
      completeFilePreparation({
        sub: SUB,
        importId: IMPORT,
        fileId: F1,
        stagingVersionId: 'v',
        attributes: { ownerId: 'x' },
        pageCount: 0,
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe('[FR-133] worker claim, lease and progress (steps 5, 6)', () => {
  it('[NFR-008] the claim needs queued or an expired lease or the same rid, and continuation <= c', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: metaItem({ status: 'processing' }) });
    const out = await claimRun({ importId: IMPORT, requestId, continuation: 1, now: NOW });
    expect(out.outcome).toBe('claimed');
    const input = lastUpdate();
    expect(input.ConditionExpression).toContain('#lease < :now OR #rid = :rid');
    expect(input.ConditionExpression).toContain('attribute_not_exists(#cont) OR #cont <= :c');
    expect(input.UpdateExpression).not.toContain('version');
    expect(input.ExpressionAttributeValues[':lease']).toBe(
      new Date(NOW.getTime() + 16 * 60_000).toISOString(),
    );
    expect(input.ExpressionAttributeValues[':c']).toBe(1);
  });

  it('[NFR-008] a refused claim (valid lease, older run) ends quietly with the current item', async () => {
    ddb
      .on(UpdateCommand)
      .rejects(conditionFailedError(metaItem({ status: 'processing', continuation: 2 })));
    expect(
      await claimRun({ importId: IMPORT, requestId, continuation: 1, now: NOW }),
    ).toMatchObject({
      outcome: 'not_claimed',
      current: { continuation: 2 },
    });
  });

  it('[FR-133] the post-batch re-read keeps only status, rid and continuation', async () => {
    ddb
      .on(GetCommand)
      .resolves({ Item: { status: 'processing', workerRequestId: requestId, continuation: 2 } });
    const state = await readRunState(IMPORT);
    expect(state).toEqual({
      exists: true,
      status: 'processing',
      workerRequestId: requestId,
      continuation: 2,
    });
    expect(runIsCurrent(state, requestId)).toBe(true);
    expect(runIsCurrent(state, 'other')).toBe(false);
    expect(runIsCurrent({ exists: true, status: 'discarded', continuation: 0 }, requestId)).toBe(
      false,
    );
    const input = ddb.commandCalls(GetCommand)[0]!.args[0].input;
    expect(input.ConsistentRead).toBe(true);
    ddb.on(GetCommand).resolves({});
    expect((await readRunState(IMPORT)).exists).toBe(false);
  });

  it('[FR-133] progress and the continuation release are fenced on the request id and never bump the version', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await recordProgress({ importId: IMPORT, requestId, now: NOW })).toBe(true);
    expect(lastUpdate().ConditionExpression).toContain('#rid = :rid');
    expect(lastUpdate().UpdateExpression).not.toContain('version');
    expect(
      await releaseForContinuation({ importId: IMPORT, requestId, nextContinuation: 1, now: NOW }),
    ).toBe(true);
    expect(lastUpdate().ExpressionAttributeValues).toMatchObject({
      ':next': 1,
      ':now': NOW.toISOString(),
    });
    ddb.on(UpdateCommand).rejects(conditionFailedError());
    expect(await recordProgress({ importId: IMPORT, requestId, now: NOW })).toBe(false);
    expect(
      await releaseForContinuation({ importId: IMPORT, requestId, nextContinuation: 1, now: NOW }),
    ).toBe(false);
  });
});

describe('[NFR-034] PAGE#, batch writes, proposals and spend (steps 6 and 8)', () => {
  it('[NFR-034] a page result above 64 KB is not written and is reported too_large', async () => {
    ddb.on(PutCommand).resolves({});
    const big = await putPageResult({
      importId: IMPORT,
      fileId: F1,
      page: 1,
      attributes: { items: 'x'.repeat(65 * 1024) },
    });
    expect(big).toMatchObject({ outcome: 'too_large' });
    expect(ddb.commandCalls(PutCommand)).toHaveLength(0);
    const ok = await putPageResult({
      importId: IMPORT,
      fileId: F1,
      page: 3,
      attributes: { outcome: 'done', items: [] },
    });
    expect(ok).toEqual({ outcome: 'written' });
    expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({
      SK: `PAGE#${F1}#003`,
      entityType: 'ImportPageResult',
    });
  });

  it('[NFR-034] BatchWrite runs 25 per call, sequentially', async () => {
    const order: number[] = [];
    ddb.on(BatchWriteCommand).callsFake((input) => {
      order.push(input.RequestItems.main.length);
      return {};
    });
    await batchWriteSequential(
      Array.from({ length: 60 }, (_, i) => ({ PutRequest: { Item: { PK: 'a', SK: String(i) } } })),
    );
    expect(order).toEqual([25, 25, 10]);
  });

  it('[NFR-034] unprocessed items are retried with a capped full-jitter backoff, then the run throws', async () => {
    const sleeps: number[] = [];
    setBatchWriteHooks({
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random: () => 1,
    });
    const item = { PutRequest: { Item: { PK: 'a', SK: '1' } } };
    ddb.on(BatchWriteCommand).resolves({ UnprocessedItems: { main: [item] } });
    await expect(batchWriteSequential([item])).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(8);
    expect(sleeps).toEqual([100, 200, 400, 800, 1600, 3200, 5000]);
  });

  it('[NFR-034] a partial result is resent until it is empty', async () => {
    const item = { PutRequest: { Item: { PK: 'a', SK: '1' } } };
    ddb
      .on(BatchWriteCommand)
      .resolvesOnce({ UnprocessedItems: { main: [item] } })
      .resolvesOnce({});
    await batchWriteSequential([item]);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(2);
  });

  it('[FR-133] a re-run deletes the stale PROP# keys that the new set no longer contains', async () => {
    ddb.on(BatchWriteCommand).resolves({});
    ddb
      .on(QueryCommand)
      .resolves({ Items: [{ SK: 'PROP#g1#vaccination#A' }, { SK: 'PROP#g1#vaccination#B' }] });
    const out = await replaceProposals(IMPORT, [
      { PK: `IMPORT#${IMPORT}`, SK: 'PROP#g1#vaccination#A', fields: {} },
    ]);
    expect(out).toEqual({ written: 1, deleted: 1 });
    const calls = ddb
      .commandCalls(BatchWriteCommand)
      .map((c) => c.args[0].input.RequestItems!.main);
    expect(calls[0]![0]).toHaveProperty('PutRequest');
    expect(calls[1]).toEqual([
      { DeleteRequest: { Key: { PK: `IMPORT#${IMPORT}`, SK: 'PROP#g1#vaccination#B' } } },
    ]);
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ProjectionExpression).toBe('#sk');
  });

  it('[NFR-034] more than 200 proposals or one above 6 KB is refused', async () => {
    await expect(
      replaceProposals(
        IMPORT,
        Array.from({ length: 201 }, (_, i) => ({ SK: `PROP#g1#a#${i}` })),
      ),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      replaceProposals(IMPORT, [{ SK: 'PROP#g1#a#1', note: 'x'.repeat(7000) }]),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('[NFR-031] spend adds flat per-model attributes in one update and skips a run with no billed page', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(
      await addSpend({
        month: '2026-12',
        modelId: 'eu.amazon.nova-lite-v1:0',
        costMicroUsd: 450,
        pagesBilled: 3,
        now: NOW,
      }),
    ).toBe(true);
    const input = lastUpdate();
    expect(input.Key).toEqual({ PK: 'AISPEND#2026-12', SK: 'TOTAL' });
    expect(input.UpdateExpression).toContain('ADD #spent :c, #pages :n, #mUsd :c, #mPages :n');
    expect(input.UpdateExpression).toContain('#exp = if_not_exists(#exp, :exp)');
    expect(input.ExpressionAttributeNames['#mUsd']).toBe('usd:eu.amazon.nova-lite-v1:0');
    expect(input.ExpressionAttributeNames['#mPages']).toBe('pages:eu.amazon.nova-lite-v1:0');
    expect(input.ExpressionAttributeValues[':exp']).toBe(Date.UTC(2027, 0, 1) / 1000 + 400 * DAY);
    const before = ddb.commandCalls(UpdateCommand).length;
    expect(
      await addSpend({ month: '2026-12', modelId: 'm', costMicroUsd: 0, pagesBilled: 0, now: NOW }),
    ).toBe(false);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(before);
    await expect(
      addSpend({ month: '2026-12', modelId: 'bad id!', costMicroUsd: 1, pagesBilled: 1, now: NOW }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('[NFR-031] the spend guard read is eventually consistent and tolerates a missing month', async () => {
    ddb.on(GetCommand).resolves({ Item: { spentMicroUsd: 12, pages: 2 } });
    expect(await getSpend('2026-12')).toEqual({ spentMicroUsd: 12, pages: 2 });
    expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBe(false);
    ddb.on(GetCommand).resolves({});
    expect(await getSpend('2026-12')).toBeUndefined();
  });
});

describe('[NFR-010] finalise (step 7)', () => {
  const run = (
    meta: Record<string, unknown>,
    outcome: 'ready_for_review' | 'partially_completed' | 'failed',
    pages = 4,
  ) =>
    finaliseImport({
      sub: SUB,
      importId: IMPORT,
      meta,
      requestId,
      outcome,
      pages,
      now: NOW,
      groups: [{ groupId: 'g1', label: 'x', identity: {} }],
    });
  const processing = (over: Record<string, unknown> = {}) =>
    metaItem({ status: 'processing', quotaMonth: '2026-12', ...over });

  it('[NFR-010] the first successful finalise commits the quota once and sets quotaCommitted', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await run(processing(), 'ready_for_review')).toEqual({ outcome: 'finalised' });
    const [meta, quota] = txItems();
    expect(meta!.Update.ConditionExpression).toContain('#status = :processing AND #rid = :rid');
    expect(meta!.Update.ConditionExpression).toContain('attribute_not_exists(#committed)');
    expect(meta!.Update.UpdateExpression).toContain('ADD #version :one REMOVE #lease');
    expect(meta!.Update.ExpressionAttributeValues[':groups']).toEqual([
      { groupId: 'g1', identity: {} },
    ]);
    expect(quota!.Update.UpdateExpression).toContain('ADD #committed :one, #pages :pages');
  });

  it('[NFR-010] a finalise after a retry adds only the new pages', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await run(processing({ quotaCommitted: true }), 'partially_completed', 2);
    const [meta, quota] = txItems();
    expect(meta!.Update.ConditionExpression).not.toContain('quotaCommitted');
    expect(quota!.Update.UpdateExpression).toContain('ADD #pages :pages');
    expect(quota!.Update.UpdateExpression).not.toContain('#committed');
    expect(quota!.Update.ExpressionAttributeValues[':pages']).toBe(2);
  });

  it('[NFR-010] failed releases the reservation without a QUOTA condition and sets quotaReleased once', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await run(processing(), 'failed');
    const [meta, quota] = txItems();
    expect(meta!.Update.ConditionExpression).toContain('attribute_not_exists(#released)');
    expect(quota!.Update.ConditionExpression).toBeUndefined();
    expect(quota!.Update.UpdateExpression).toContain('ADD #counted :minusOne');
  });

  it('[NFR-010] failed with the reservation already released or committed writes META only', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    await run(processing({ quotaReleased: true }), 'failed');
    expect(txItems(0)).toHaveLength(1);
    await run(processing({ quotaCommitted: true }), 'failed');
    expect(txItems(1)).toHaveLength(1);
  });

  it('[NFR-010] a Lambda retry after a committed finalise is not_current (idempotent)', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect(await run(processing(), 'ready_for_review')).toEqual({ outcome: 'not_current' });
  });
});

describe('[FR-133] patch and retry (steps 8, 9)', () => {
  it('[FR-144] a META patch bumps the version, checks the version and stores no group label', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: metaItem({ version: 5 }) });
    const out = await patchImportMeta({
      sub: SUB,
      importId: IMPORT,
      expectedVersion: 4,
      statuses: ['ready_for_review', 'partially_completed'],
      set: { groups: [{ groupId: 'g1', label: 'Pet 1', identity: {} }] },
      now: NOW,
    });
    expect(out.outcome).toBe('updated');
    const input = lastUpdate();
    expect(input.UpdateExpression).toContain('ADD #version :one');
    expect(input.ConditionExpression).toContain('#version = :v');
    expect(Object.values(input.ExpressionAttributeValues)).toContainEqual([
      { groupId: 'g1', identity: {} },
    ]);
    await expect(
      patchImportMeta({
        sub: SUB,
        importId: IMPORT,
        expectedVersion: 4,
        statuses: ['draft'],
        set: { status: 'queued' },
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('[FR-144] a stale patch returns the current item; another owner reads as not found', async () => {
    const set = { keepOriginals: false };
    ddb.on(UpdateCommand).rejects(conditionFailedError(metaItem({ version: 9 })));
    expect(
      await patchImportMeta({
        sub: SUB,
        importId: IMPORT,
        expectedVersion: 4,
        statuses: ['draft'],
        set,
        now: NOW,
      }),
    ).toMatchObject({ outcome: 'conflict', current: { version: 9 } });
    ddb.on(UpdateCommand).rejects(conditionFailedError(metaItem({ ownerId: OTHER_SUB })));
    expect(
      await patchImportMeta({
        sub: SUB,
        importId: IMPORT,
        expectedVersion: 4,
        statuses: ['draft'],
        set,
        now: NOW,
      }),
    ).toEqual({ outcome: 'not_found' });
  });

  const retryBase = {
    sub: SUB,
    importId: IMPORT,
    expectedVersion: 3,
    currentMonth: '2027-01',
    monthlyLimit: 5,
    now: NOW,
  };

  it('[FR-133] retry from failed re-reserves on the retry month and clears the run attributes', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const meta = metaItem({ status: 'failed', quotaReleased: true, quotaMonth: '2026-12' });
    expect(await retryImport({ ...retryBase, meta })).toEqual({
      outcome: 'queued',
      reserved: true,
    });
    const [m, q] = txItems();
    expect(txItems()).toHaveLength(2);
    expect(m!.Update.UpdateExpression).toContain(
      'REMOVE #released, #triggeredAt, #cont, #reason, #rid, #lease',
    );
    expect(m!.Update.UpdateExpression).toContain('#quotaMonth = :month');
    expect(m!.Update.ExpressionAttributeValues[':month']).toBe('2027-01');
    expect(q!.Update.Key.SK).toBe('QUOTA#2027-01');
  });

  it('[FR-133] retry from partially_completed or a derived timeout keeps its reservation (no QUOTA write)', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(
      await retryImport({
        ...retryBase,
        meta: metaItem({
          status: 'partially_completed',
          quotaCommitted: true,
          quotaMonth: '2026-12',
        }),
      }),
    ).toEqual({ outcome: 'queued', reserved: false });
    expect(
      await retryImport({
        ...retryBase,
        meta: metaItem({ status: 'processing', quotaMonth: '2026-12' }),
      }),
    ).toEqual({ outcome: 'queued', reserved: false });
    expect(txItems(0)).toHaveLength(1);
    expect(txItems(1)).toHaveLength(1);
    expect(txItems(0)[0]!.Update.UpdateExpression).not.toContain('#quotaMonth');
    expect(txItems(1)[0]!.Update.ExpressionAttributeValues[':from']).toBe('processing');
  });

  it('[NFR-010] retry over the monthly limit is quota_exceeded; a stale version is a conflict', async () => {
    const meta = metaItem({ status: 'failed', quotaReleased: true });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'None' },
          { code: 'ConditionalCheckFailed', item: { importsCounted: 5 } },
        ]),
      );
    expect(await retryImport({ ...retryBase, meta })).toMatchObject({
      outcome: 'quota_exceeded',
      usage: { importsCounted: 5 },
    });
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'ConditionalCheckFailed', item: metaItem({ status: 'queued' }) },
          { code: 'None' },
        ]),
      );
    expect(await retryImport({ ...retryBase, meta })).toMatchObject({ outcome: 'conflict' });
  });

  it('[FR-133] the failed pages restart from zero attempts', async () => {
    ddb.on(UpdateCommand).resolves({});
    await resetFailedPages(IMPORT, [`PAGE#${F1}#001`, `PAGE#${F1}#002`]);
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(2);
    expect(lastUpdate().ExpressionAttributeValues).toEqual({ ':zero': 0 });
  });
});

describe('[FR-133] proposal updates (007-F)', () => {
  it('[FR-144] an autosave checks the version, aliases the edited field and bumps the version', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { version: 2 } });
    const out = await updateProposal({
      importId: IMPORT,
      sk: 'PROP#g1#vaccination#P1',
      expectedVersion: 1,
      set: { acknowledged: ['batch'] },
      setEdited: { product: 'Rabisin' },
      requireDecision: 'undecided',
    });
    expect(out.outcome).toBe('updated');
    const input = lastUpdate();
    expect(input.UpdateExpression).toContain('#edited.#e0 = :e0');
    expect(input.UpdateExpression).toContain('ADD #version :one');
    expect(input.ConditionExpression).toContain('#decision = :decision');
    expect(input.ExpressionAttributeNames['#e0']).toBe('product');
  });

  it('[FR-144] a conflict returns the current proposal and an invalid field name is refused', async () => {
    ddb.on(UpdateCommand).rejects(conditionFailedError({ version: 4, decision: 'accepted' }));
    expect(
      await updateProposal({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        expectedVersion: 1,
        set: { decision: 'rejected' },
      }),
    ).toMatchObject({ outcome: 'conflict', current: { version: 4 } });
    await expect(
      updateProposal({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        expectedVersion: 1,
        setEdited: { 'a.b': 1 },
      }),
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      updateProposal({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        expectedVersion: 1,
        set: { confirmState: 'done' },
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe('[FR-134] discard (step 10, 007-T)', () => {
  const base = { sub: SUB, importId: IMPORT, expectedVersion: 2, now: NOW };

  it('[FR-134] discarding a queued import releases its reservation in the same transaction', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const meta = metaItem({ status: 'queued', quotaMonth: '2026-12' });
    expect(await beginDiscard({ ...base, meta })).toEqual({
      outcome: 'discarded',
      releasedQuota: true,
    });
    const [m, q] = txItems();
    expect(m!.Update.UpdateExpression).toContain('#step = :children');
    expect(m!.Update.UpdateExpression).not.toContain('#exp');
    expect(m!.Update.ConditionExpression).toContain('attribute_not_exists(#released)');
    expect(q!.Update.UpdateExpression).toContain('ADD #counted :minusOne');
  });

  it('[FR-134] discarding a draft, a ready or a failed import writes no QUOTA item (CL-25)', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    for (const status of ['draft', 'ready_for_review', 'failed']) {
      expect(
        await beginDiscard({ ...base, meta: metaItem({ status, quotaMonth: '2026-12' }) }),
      ).toEqual({ outcome: 'discarded', releasedQuota: false });
    }
    expect(
      ddb
        .commandCalls(TransactWriteCommand)
        .every((c) => c.args[0].input.TransactItems!.length === 1),
    ).toBe(true);
  });

  it('[FR-134] a confirming import cannot be discarded and a stale version conflicts', async () => {
    expect(await beginDiscard({ ...base, meta: metaItem({ status: 'confirming' }) })).toMatchObject(
      { outcome: 'conflict' },
    );
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed', item: metaItem({ version: 7 }) }]));
    expect(
      await beginDiscard({ ...base, meta: metaItem({ status: 'ready_for_review' }) }),
    ).toMatchObject({ outcome: 'conflict', current: { version: 7 } });
  });

  it('[FR-134] the children and the upload objects are deleted from the deterministic keys, META excluded', async () => {
    ddb.on(QueryCommand).resolves({
      Items: [
        { SK: `FILE#${F1}`, source: 'upload', pages: 2 },
        { SK: `FILE#${F2}`, source: 'vault' },
        { SK: 'META' },
        { SK: `PAGE#${F1}#001` },
        { SK: 'PROP#g1#a#1' },
      ],
    });
    ddb.on(BatchWriteCommand).resolves({});
    const deleteS3 = vi.fn().mockResolvedValue(undefined);
    const out = await deleteImportChildren(SUB, IMPORT, deleteS3);
    expect(out.deleted).toBe(4);
    const deleted = ddb
      .commandCalls(BatchWriteCommand)[0]!
      .args[0].input.RequestItems!.main!.map((r) => (r as any).DeleteRequest.Key.SK);
    expect(deleted).not.toContain('META');
    expect(deleted).toHaveLength(4);
    expect(deleteS3).toHaveBeenCalledWith(importFileS3Keys(SUB, IMPORT, F1, 2));
    expect(importFileS3Keys(SUB, IMPORT, F1, 2)).toHaveLength(4);
    expect(importFileS3Keys(SUB, IMPORT, F1)).toHaveLength(22);
    expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ConsistentRead).toBe(true);
  });

  it('[FR-134] the tombstone gets its 1-day TTL only after the children are gone, and a resume is safe', async () => {
    ddb.on(QueryCommand).resolves({ Items: [{ SK: 'META' }] });
    ddb.on(UpdateCommand).resolves({});
    await completeDiscard(SUB, IMPORT, NOW, vi.fn());
    const input = lastUpdate();
    expect(input.ExpressionAttributeValues[':exp']).toBe(NOW_S + DAY);
    expect(input.ExpressionAttributeValues[':done']).toBe('done');
    expect(input.ConditionExpression).toContain('#status = :discarded');
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
  });
});

describe('[FR-133] confirm (step 11, 007-U)', () => {
  it('[FR-133] confirm moves ready or partial to confirming with the version; a confirming import resumes without a write', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(
      await startConfirm({
        sub: SUB,
        importId: IMPORT,
        meta: metaItem({ status: 'ready_for_review' }),
        expectedVersion: 4,
        total: 12,
        now: NOW,
      }),
    ).toEqual({ outcome: 'started' });
    expect(lastUpdate().ConditionExpression).toContain(
      '#status IN (:ready, :partial) AND #version = :v',
    );
    expect(lastUpdate().ExpressionAttributeValues[':pre']).toBe('ready_for_review'); // R-33
    expect(lastUpdate().ExpressionAttributeValues[':progress']).toEqual({
      step: 'start',
      done: 0,
      total: 12,
    });
    const writes = ddb.commandCalls(UpdateCommand).length;
    expect(
      await startConfirm({
        sub: SUB,
        importId: IMPORT,
        meta: metaItem({ status: 'confirming' }),
        expectedVersion: 1,
        total: 12,
        now: NOW,
      }),
    ).toEqual({ outcome: 'resumed' });
    expect(ddb.commandCalls(UpdateCommand)).toHaveLength(writes);
  });

  it('[FR-133] a concurrent confirm is resumed and a changed version is a conflict', async () => {
    const args = {
      sub: SUB,
      importId: IMPORT,
      meta: metaItem({ status: 'ready_for_review' }),
      expectedVersion: 4,
      total: 1,
      now: NOW,
    };
    ddb.on(UpdateCommand).rejects(conditionFailedError(metaItem({ status: 'confirming' })));
    expect(await startConfirm(args)).toEqual({ outcome: 'resumed' });
    ddb.on(UpdateCommand).rejects(conditionFailedError(metaItem({ status: 'discarded' })));
    expect(await startConfirm(args)).toMatchObject({ outcome: 'conflict' });
    ddb.on(UpdateCommand).rejects(conditionFailedError(metaItem({ ownerId: OTHER_SUB })));
    expect(await startConfirm(args)).toEqual({ outcome: 'not_found' });
  });

  it('[FR-144] the claim marks the proposal writing on its read version and decision (late autosave race)', async () => {
    ddb.on(UpdateCommand).resolves({ Attributes: { version: 3, confirmState: 'writing' } });
    expect(
      await claimProposalForConfirm({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        version: 2,
        decision: 'accepted',
      }),
    ).toMatchObject({ outcome: 'claimed' });
    expect(lastUpdate().UpdateExpression).toBe('SET #state = :writing ADD #version :one');
    expect(lastUpdate().ConditionExpression).toContain('#version = :v AND #decision = :d');
    ddb.on(UpdateCommand).rejects(conditionFailedError({ version: 4, decision: 'accepted' }));
    expect(
      await claimProposalForConfirm({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        version: 2,
        decision: 'accepted',
      }),
    ).toMatchObject({ outcome: 'conflict', current: { version: 4 } });
  });

  it('[FR-214] results are stored with confirmState done, only on a held claim', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(
      await completeProposalForConfirm({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        results: { createdRecordId: 'R1' },
      }),
    ).toBe(true);
    expect(lastUpdate().ConditionExpression).toContain('#state = :writing');
    expect(lastUpdate().ExpressionAttributeValues[':done']).toBe('done');
    ddb.on(UpdateCommand).rejects(conditionFailedError());
    expect(
      await completeProposalForConfirm({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        results: { skippedReason: 'duplicate' },
      }),
    ).toBe(false);
    await expect(
      completeProposalForConfirm({
        importId: IMPORT,
        sk: 'PROP#g1#a#1',
        results: { petName: 'x' },
      }),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('[FR-134] the confirmed transaction removes the META TTL and extends at most 10 FILE# to 30 days', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    const fileIds = Array.from(
      { length: 10 },
      (_, i) => `9Z8Y7X6W5V4T3S2R1Q0P9N8M${String(i).padStart(2, '0')}`,
    );
    expect(await finishConfirm({ sub: SUB, importId: IMPORT, fileIds, now: NOW })).toEqual({
      outcome: 'confirmed',
    });
    const items = txItems();
    expect(items).toHaveLength(11);
    expect(items[0]!.Update.UpdateExpression).toContain('REMOVE #exp, #progress');
    // CR-007-02: the originals job is marked pending in the same transaction as `confirmed`
    expect(items[0]!.Update.UpdateExpression).toContain('#job = :job');
    expect(items[0]!.Update.ExpressionAttributeNames['#job']).toBe('originalsJob');
    expect(items[0]!.Update.ExpressionAttributeValues[':job']).toEqual({
      invokedAt: NOW.toISOString(),
      status: 'pending',
    });
    expect(items[1]!.Update.ExpressionAttributeValues[':exp']).toBe(NOW_S + 30 * DAY);
    await expect(
      finishConfirm({ sub: SUB, importId: IMPORT, fileIds: [...fileIds, F1], now: NOW }),
    ).rejects.toBeInstanceOf(RangeError);
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect(await finishConfirm({ sub: SUB, importId: IMPORT, fileIds: [F1], now: NOW })).toEqual({
      outcome: 'not_confirming',
    });
  });
});

describe('[FR-133] CR-007-01 failStaleFile and CR-007-06 abortConfirm', () => {
  it('[FR-133] ends a stuck file upload_missing and decrements filesPending in one transaction, only while queued', async () => {
    ddb.on(TransactWriteCommand).resolves({});
    expect(await failStaleFile(IMPORT, F1, NOW)).toBe(true);
    const items = txItems();
    expect(items).toHaveLength(2);
    expect(items[0]!.Update.ExpressionAttributeValues).toMatchObject({
      ':failed': 'failed',
      ':reason': 'upload_missing',
    });
    expect(items[0]!.Update.ConditionExpression).toContain('#checkingAt < :stale'); // CR-007-19
    expect(items[0]!.Update.ExpressionAttributeValues[':stale']).toBe(
      new Date(NOW.getTime() - 150_000).toISOString(),
    );
    expect(items[1]!.Update.UpdateExpression).toBe('ADD #filesPending :minusOne');
    expect(items[1]!.Update.ConditionExpression).toContain('#filesPending > :zero');
    expect(items[1]!.Update.ExpressionAttributeValues[':queued']).toBe('queued');
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]));
    expect(await failStaleFile(IMPORT, F1, NOW)).toBe(false);
  });

  it('[FR-142] abortConfirm moves confirming back to ready_for_review, and is a no-op otherwise', async () => {
    ddb.on(UpdateCommand).resolves({});
    expect(await abortConfirm({ sub: SUB, importId: IMPORT, now: NOW })).toBe(true);
    const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
    expect(input.UpdateExpression).toContain('REMOVE #progress');
    expect(input.ConditionExpression).toContain('#status = :confirming');
    expect(input.ExpressionAttributeValues).toMatchObject({ ':ready': 'ready_for_review' });
    expect(input.UpdateExpression).not.toContain('#partial');
    // R-33: restores the pre-confirm status and marks a partly written import
    ddb.on(UpdateCommand).resolves({});
    await abortConfirm({
      sub: SUB,
      importId: IMPORT,
      now: NOW,
      restoreTo: 'partially_completed',
      partial: true,
    });
    const second = ddb.commandCalls(UpdateCommand)[1]!.args[0].input;
    expect(second.ExpressionAttributeValues).toMatchObject({
      ':ready': 'partially_completed',
      ':true': true,
    });
    expect(second.ExpressionAttributeNames).toMatchObject({
      '#partial': 'partialConfirm',
      '#exp': 'expiresAt',
    });
    expect(second.UpdateExpression).toContain('REMOVE #progress, #exp'); // CR-007-25: never TTL-deleted
    expect(input.UpdateExpression).not.toContain('#exp');
    ddb.on(UpdateCommand).rejects(conditionFailedError());
    expect(await abortConfirm({ sub: SUB, importId: IMPORT, now: NOW })).toBe(false);
  });
});
