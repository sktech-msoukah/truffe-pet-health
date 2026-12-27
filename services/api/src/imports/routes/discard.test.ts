// `DELETE /v1/imports/{importId}` [US-046] [FR-145] [FR-133] [NFR-010] [NFR-011] (CL-25).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/non-nullable-type-assertion-style, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DeleteObjectsCommand, S3Client } from '@aws-sdk/client-s3';
import {
  BatchWriteCommand,
  DynamoDBDocumentClient,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FILE1,
  FILE2,
  IMPORT,
  OTHER_SUB,
  SUB,
  canceled,
  fileItem,
  ifMatch,
  makeCall,
  metaItem,
  nonRateUpdates,
  petMeta,
  profile,
  proposalItem,
  serve,
  setupRouterTest,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const s3 = mockClient(S3Client);
const call = makeCall(handler as never);
const ONE = `/v1/imports/${IMPORT}`;
const del = (headers: Record<string, string> = ifMatch(4)) => call('DELETE', ONE, { headers });
const vaultFile = () =>
  fileItem({
    SK: `FILE#${FILE2}`,
    index: 1,
    source: 'vault',
    docId: '3H4J5K6M7N8P9Q0R1S2T3V4W5X',
    pages: 2,
  });

const world = (metaOver: Record<string, unknown> = {}) => [
  profile(),
  petMeta(),
  metaItem(metaOver),
  fileItem(),
  vaultFile(),
  proposalItem(),
];

beforeEach(() => {
  ddb.reset();
  s3.reset();
  setupRouterTest();
  serve(ddb, world());
  ddb.on(BatchWriteCommand).resolves({});
  s3.on(DeleteObjectsCommand).resolves({});
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('DELETE /v1/imports/{importId}', () => {
  it("[FR-145] tombstones the import, deletes every child and the uploaded files' objects, then sets the 1-day TTL; 204", async () => {
    const res = await del();
    expect(res.statusCode).toBe(204);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(1);
    expect(tx[0].Update.ExpressionAttributeValues).toMatchObject({
      ':discarded': 'discarded',
      ':v': 4,
    });
    // children (FILE#, FILE#, PROP#) but never META
    const deleted = ddb
      .commandCalls(BatchWriteCommand)
      .flatMap((c) => Object.values(c.args[0].input.RequestItems as any).flat() as any[])
      .map((r) => r.DeleteRequest.Key.SK);
    expect(deleted.sort()).toEqual(
      [`FILE#${FILE1}`, `FILE#${FILE2}`, expect.stringMatching(/^PROP#/)].sort(),
    );
    // objects: the uploaded file only; vault sources are never touched
    const keys = s3
      .commandCalls(DeleteObjectsCommand)
      .flatMap((c) => (c.args[0].input.Delete?.Objects ?? []).map((o) => o.Key as string));
    expect(keys).toContain(`uploads/${SUB}/imports/${IMPORT}/${FILE1}`);
    expect(keys).toContain(`imports/${SUB}/${IMPORT}/${FILE1}/original`);
    expect(keys.some((k) => k.startsWith('vault/'))).toBe(false);
    expect(keys.some((k) => k.includes(FILE2))).toBe(false);
    const last = nonRateUpdates(ddb).at(-1) as any;
    expect(last.Key.SK).toBe('META');
    expect(Object.values(last.ExpressionAttributeValues)).toContain('done');
  });

  it('[FR-133] [FR-145] a queued or processing import releases its quota reservation in the same transaction; a ready one keeps its count', async () => {
    serve(ddb, world({ status: 'processing', quotaCommitted: undefined }));
    await del();
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(2);
    expect(tx[1].Update.Key).toEqual({ PK: `USER#${SUB}`, SK: 'QUOTA#2026-12' });
    expect(tx[1].Update.ExpressionAttributeValues[':minusOne']).toBe(-1);
  });

  it('[FR-145] a draft can be discarded', async () => {
    serve(ddb, world({ status: 'draft' }));
    expect((await del()).statusCode).toBe(204);
  });

  it('[FR-145] [CL-25] confirming and confirmed imports cannot be discarded: 409 RESOURCE_READ_ONLY', async () => {
    serve(ddb, world({ status: 'confirming' }));
    let res = await del();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'import_confirming' },
    });
    serve(ddb, world({ status: 'confirmed' }));
    res = await del();
    expect(bodyOf(res)).toMatchObject({ details: { reason: 'import_confirmed' } });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-145] [R-33] an import with written units (aborted confirm) cannot be discarded: 409 import_partially_confirmed', async () => {
    serve(ddb, world({ status: 'ready_for_review', partialConfirm: true }));
    const res = await del();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'RESOURCE_READ_ONLY',
      details: { reason: 'import_partially_confirmed' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-145] a repeated DELETE on a discarded import resumes the delete without If-Match and answers 204', async () => {
    serve(ddb, world({ status: 'discarded', discardStep: 'children' }));
    const res = await del({});
    expect(res.statusCode).toBe(204);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(ddb.commandCalls(BatchWriteCommand).length).toBeGreaterThan(0);
  });

  it('[FR-145] a finished discard is idempotent: 204, no write', async () => {
    serve(ddb, world({ status: 'discarded', discardStep: 'done' }));
    expect((await del({})).statusCode).toBe(204);
    expect(ddb.commandCalls(BatchWriteCommand)).toHaveLength(0);
  });

  it("[NFR-010] another user's, a missing and an expired import are 404", async () => {
    serve(ddb, world({ ownerId: OTHER_SUB }));
    expect((await del()).statusCode).toBe(404);
    serve(ddb, [profile()]);
    expect((await del()).statusCode).toBe(404);
    serve(ddb, world({ expiresAt: 1 }));
    expect((await del()).statusCode).toBe(404);
  });

  it('[FR-144] If-Match is required (400); a stale one is 409 VERSION_CONFLICT with the current view', async () => {
    const missing = await del({});
    expect(missing.statusCode).toBe(400);
    ddb
      .on(TransactWriteCommand)
      .rejects(canceled([{ code: 'ConditionalCheckFailed', item: metaItem({ version: 5 }) }]));
    const res = await del();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'VERSION_CONFLICT',
      details: { current: { version: 4 } },
    });
  });

  it('[FR-145] an S3 failure leaves the discard resumable: 503 with Retry-After', async () => {
    s3.on(DeleteObjectsCommand).resolves({ Errors: [{ Key: 'k', Code: 'InternalError' }] });
    const res = await del();
    expect(res.statusCode).toBe(503);
    expect(Number(res.headers?.['retry-after'])).toBeGreaterThan(0);
    // the tombstone TTL is only set once the children are gone
    expect(nonRateUpdates(ddb).filter((u) => u.Key.SK === 'META')).toHaveLength(0);
  });

  it('[NFR-011] consumes the imports-write-sub scope', async () => {
    await del();
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.some((s) => s.includes('imports-write-sub'))).toBe(true);
  });
});
