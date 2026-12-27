// `POST /v1/imports/{importId}/submit` [US-044] [FR-123] [FR-126] [NFR-010] [NFR-011] (CL-04, CL-30, CL-31).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, type vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { resetModeCache } from '../ai/mode.ts';
import { handler } from '../handler.ts';
import {
  FILE1,
  FILE2,
  IMPORT,
  OTHER_SUB,
  SUB,
  canceled,
  conditionFailedError,
  fileItem,
  idemKey,
  makeCall,
  metaItem,
  nonRateUpdates,
  petMeta,
  profile,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const call = makeCall(handler as never);
const URL_PATH = `/v1/imports/${IMPORT}/submit`;
const submit = (headers: Record<string, string> = idemKey()) => call('POST', URL_PATH, { headers });

const draft = (over: Record<string, unknown> = {}) =>
  clean(
    metaItem({
      status: 'draft',
      fileCount: 2,
      filesPending: 0,
      pageCount: 0,
      version: 1,
      readyAt: undefined,
      submittedAt: undefined,
      quotaMonth: undefined,
      quotaCommitted: undefined,
      lastProgressAt: '2026-12-26T08:59:00.000Z',
      ...over,
    }),
  );
const clean = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const f1 = (over: Record<string, unknown> = {}) => fileItem({ status: 'checking', ...over });
const f2 = (over: Record<string, unknown> = {}) =>
  fileItem({ SK: `FILE#${FILE2}`, index: 1, status: 'done', ...over });
const stagingKey = (fileId: string) => `uploads/${SUB}/imports/${IMPORT}/${fileId}`;

let store: Map<string, any>;
let invoker: ReturnType<typeof vi.fn>;

/** A successful submit transaction turns the stored META into `queued` (what the follow-up read sees). */
const applySubmit = () =>
  ddb.on(TransactWriteCommand).callsFake(() => {
    const meta = store.get(`IMPORT#${IMPORT}|META`);
    store.set(`IMPORT#${IMPORT}|META`, {
      ...meta,
      status: 'queued',
      version: 2,
      submittedAt: '2026-12-26T09:00:00.000Z',
      lastProgressAt: '2026-12-26T09:00:00.000Z',
    });
    return {};
  });

beforeEach(() => {
  ddb.reset();
  s3.reset();
  invoker = setupRouterTest().invoker;
  store = serve(ddb, [profile(), petMeta(), draft(), f1(), f2()]);
  applySubmit();
  s3.on(ListObjectsV2Command).resolves({
    Contents: [{ Key: stagingKey(FILE1) }, { Key: stagingKey(FILE2) }],
    IsTruncated: false,
  });
  delete process.env.ENV_NAME;
  delete process.env.APP_ENV;
  delete process.env.EXTRACTOR_MODE_PARAMETER;
  resetModeCache();
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
  delete process.env.ENV_NAME;
  delete process.env.APP_ENV;
});

describe('POST /v1/imports/{importId}/submit', () => {
  it('[FR-126] draft -> queued in ONE transaction: pins, 30-day expiry, quota reserve under the monthly limit; then the one-shot trigger', async () => {
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ importId: IMPORT, status: 'queued', version: 2 });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(4);
    const v = tx[0].Update.ExpressionAttributeValues;
    expect(v).toMatchObject({
      ':next': 'queued',
      ':v': 1,
      ':draft': 'draft',
      ':quotaMonth': '2026-12',
    });
    expect(Object.values(v)).toEqual(
      expect.arrayContaining(['fake', 'eu.amazon.nova-lite-v1:0', 'p1', 'c0']),
    );
    expect(v[':exp']).toBe(Math.floor(Date.parse('2026-12-26T08:00:00.000Z') / 1000) + 30 * 86_400);
    expect(tx[1].Update.Key).toEqual({ PK: `USER#${SUB}`, SK: 'QUOTA#2026-12' });
    expect(tx[1].Update.ExpressionAttributeValues[':limit']).toBe(20);
    // trigger: one conditional `triggeredAt` update, one asynchronous invoke
    expect(
      nonRateUpdates(ddb).filter(
        (u) =>
          u.UpdateExpression.includes('triggeredAt') ||
          JSON.stringify(u.ExpressionAttributeNames).includes('triggeredAt'),
      ),
    ).toHaveLength(1);
    expect(invoker).toHaveBeenCalledTimes(1);
    expect(invoker).toHaveBeenCalledWith({ importId: IMPORT, continuation: 0 });
  });

  it('[FR-126] a file still being prepared keeps the import from triggering (the preparation fires the trigger later)', async () => {
    ddb.on(UpdateCommand).callsFake((input: { Key: { PK: string } }) => {
      if (input.Key.PK.startsWith('IMPORT#')) throw conditionFailedError();
      return { Attributes: { count: 1 } };
    });
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[FR-123] an upload whose object never arrived is marked failed upload_missing in the same transaction', async () => {
    s3.on(ListObjectsV2Command).resolves({
      Contents: [{ Key: stagingKey(FILE1) }],
      IsTruncated: false,
    });
    store.set(`IMPORT#${IMPORT}|FILE#${FILE2}`, f2({ status: 'uploading' }));
    await submit();
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    const missing = tx.find((t) => t.Update.Key.SK === `FILE#${FILE2}`).Update;
    expect(missing.ExpressionAttributeValues).toMatchObject({
      ':failed': 'failed',
      ':reason': 'upload_missing',
    });
    expect(tx[0].Update.ExpressionAttributeValues[':minusMissing']).toBe(-1);
  });

  it('[FR-123] [US-044] when every upload is missing the import ends failed upload_missing with no reservation and no trigger', async () => {
    s3.on(ListObjectsV2Command).resolves({ Contents: [], IsTruncated: false });
    store.set(`IMPORT#${IMPORT}|FILE#${FILE1}`, f1({ status: 'uploading' }));
    store.set(`IMPORT#${IMPORT}|FILE#${FILE2}`, f2({ status: 'uploading' }));
    ddb.on(TransactWriteCommand).callsFake(() => {
      store.set(`IMPORT#${IMPORT}|META`, {
        ...store.get(`IMPORT#${IMPORT}|META`),
        status: 'failed',
        reason: 'upload_missing',
        version: 2,
      });
      return {};
    });
    const res = await submit();
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx.some((t) => t.Update.Key.PK.startsWith('USER#'))).toBe(false);
    expect(bodyOf(res)).toMatchObject({ status: 'failed', reason: 'upload_missing' });
    expect((bodyOf(res) as any).actions).toEqual(['enter_manually', 'discard']);
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[FR-126] a call on an already submitted import answers 200 with the current view and writes nothing (idempotent)', async () => {
    serve(ddb, [
      profile(),
      metaItem({ status: 'queued', version: 2, lastProgressAt: '2026-12-26T08:59:00.000Z' }),
      fileItem(),
    ]);
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect((bodyOf(res) as any).status).toBe('queued');
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(s3.commandCalls(ListObjectsV2Command)).toHaveLength(0);
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[FR-126] [NFR-011] the monthly quota reached is 409 LIMIT_REACHED monthly_imports { max }', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'None' },
          { code: 'ConditionalCheckFailed', item: { importsCounted: 20 } },
          { code: 'None' },
          { code: 'None' },
        ]),
      );
    const res = await submit();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'monthly_imports', max: 20 },
    });
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[FR-126] a META that changed between the read and the write is re-read once', async () => {
    let n = 0;
    ddb.on(TransactWriteCommand).callsFake(() => {
      n += 1;
      if (n === 1)
        throw canceled([
          { code: 'ConditionalCheckFailed', item: draft({ version: 2 }) },
          { code: 'None' },
          { code: 'None' },
          { code: 'None' },
        ]);
      store.set(`IMPORT#${IMPORT}|META`, {
        ...store.get(`IMPORT#${IMPORT}|META`),
        status: 'queued',
        version: 3,
      });
      return {};
    });
    const res = await submit();
    expect(res.statusCode).toBe(200);
    expect(n).toBe(2);
  });

  it('[CL-31] prod always pins amazon-bedrock; dev with a closed window pins fake', async () => {
    process.env.APP_ENV = 'prod';
    resetModeCache();
    await submit();
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    const values = Object.values(tx[0].Update.ExpressionAttributeValues);
    expect(values).toContain('amazon-bedrock');
    expect(values).not.toContain('fake');
  });

  it("[NFR-010] another user's, a missing and a discarded import are 404", async () => {
    serve(ddb, [profile(), draft({ ownerId: OTHER_SUB }), f1()]);
    expect((await submit()).statusCode).toBe(404);
    serve(ddb, [profile()]);
    expect((await submit()).statusCode).toBe(404);
    serve(ddb, [profile(), draft({ status: 'discarded' }), f1()]);
    expect((await submit()).statusCode).toBe(404);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-034] a missing Idempotency-Key is a 400 on the header', async () => {
    const res = await submit({});
    expect(res.statusCode).toBe(400);
  });

  it('[FR-126] a listing failure is a retryable 503 with Retry-After', async () => {
    store.set(`IMPORT#${IMPORT}|FILE#${FILE1}`, f1({ status: 'uploading' }));
    s3.on(ListObjectsV2Command).rejects(new Error('boom'));
    const res = await submit();
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers?.['retry-after'])).toBeGreaterThan(0);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[NFR-011] consumes the imports-write-sub scope', async () => {
    await submit();
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.some((s) => s.includes('imports-write-sub'))).toBe(true);
  });
});
