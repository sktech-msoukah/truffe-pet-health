// `POST /v1/imports/{importId}/retry` [US-046] [FR-133] [FR-126] [NFR-010] [NFR-011] (CL-26).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unnecessary-type-assertion -- untyped mock inputs */
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, type vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FILE1,
  IMPORT,
  OTHER_SUB,
  canceled,
  fileItem,
  idemKey,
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
const call = makeCall(handler as never);
const PATH = `/v1/imports/${IMPORT}/retry`;
const retry = (headers: Record<string, string> = idemKey()) => call('POST', PATH, { headers });
const FRESH = '2026-12-26T08:59:00.000Z';
const page = (n: number, outcome: string) => ({
  PK: `IMPORT#${IMPORT}`,
  SK: `PAGE#${FILE1}#00${n}`,
  outcome,
  attempts: 4,
});
const failedMeta = (over: Record<string, unknown> = {}) =>
  metaItem({ status: 'failed', reason: 'all_files_failed', quotaReleased: true, quotaCommitted: undefined, lastProgressAt: FRESH, version: 6, ...over });

let store: Map<string, any>;
let invoker: ReturnType<typeof vi.fn>;
const world = (meta: Record<string, unknown>, extra: Record<string, unknown>[] = []) => {
  store = serve(ddb, [
    profile(),
    petMeta(),
    Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== undefined)),
    fileItem({ status: 'failed', reason: 'all_pages_failed' }),
    page(1, 'failed'),
    page(2, 'done'),
    ...extra,
  ]);
  ddb.on(TransactWriteCommand).callsFake(() => {
    store.set(`IMPORT#${IMPORT}|META`, { ...store.get(`IMPORT#${IMPORT}|META`), status: 'queued', version: 7, lastProgressAt: FRESH });
    return {};
  });
};

beforeEach(() => {
  ddb.reset();
  invoker = setupRouterTest().invoker;
  world(failedMeta());
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('POST /v1/imports/{importId}/retry', () => {
  it('[FR-133] [US-046] a failed import is queued again: META + quota reserve in one transaction, only failed pages reset, failed files requeued, one trigger', async () => {
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ status: 'queued', version: 7 });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(2);
    expect(tx[0].Update.ExpressionAttributeValues).toMatchObject({ ':queued': 'queued', ':from': 'failed', ':v': 6, ':month': '2026-12' });
    expect(tx[1].Update.ExpressionAttributeValues[':limit']).toBe(20);
    const ups = nonRateUpdates(ddb);
    const resets = ups.filter((u) => String(u.Key.SK).startsWith('PAGE#'));
    expect(resets.map((u) => u.Key.SK)).toEqual([`PAGE#${FILE1}#001`]);
    expect(ups.some((u) => u.Key.SK === `FILE#${FILE1}`)).toBe(true);
    expect(invoker).toHaveBeenCalledTimes(1);
    expect(invoker).toHaveBeenCalledWith({ importId: IMPORT, continuation: 0 });
  });

  it('[FR-133] a partially completed import with no decision keeps its reservation: no quota item', async () => {
    world(metaItem({ status: 'partially_completed', lastProgressAt: FRESH, version: 6 }));
    store.set(`IMPORT#${IMPORT}|PROP#g1#rabies_vaccination#x`, proposalItem());
    const res = await retry();
    expect(res.statusCode).toBe(200);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(1);
  });

  it('[FR-133] a partially completed import with a decision is not retryable: 409 import_not_retryable', async () => {
    world(metaItem({ status: 'partially_completed', lastProgressAt: FRESH }), [proposalItem({ decision: 'accepted' })]);
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'RESOURCE_READ_ONLY', details: { reason: 'import_not_retryable' } });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-133] a stuck import (no progress for 20 minutes, stored processing) is retried without a second reservation', async () => {
    world(metaItem({ status: 'processing', lastProgressAt: '2026-12-26T08:00:00.000Z', quotaCommitted: undefined, version: 6 }));
    const res = await retry();
    expect(res.statusCode).toBe(200);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(1);
    expect(tx[0].Update.ExpressionAttributeValues[':from']).toBe('processing');
  });

  it('[FR-133] ready, in-flight, confirmed and upload_missing imports are not retryable', async () => {
    for (const over of [
      { status: 'ready_for_review' },
      { status: 'queued', lastProgressAt: FRESH },
      { status: 'confirmed' },
      { status: 'failed', reason: 'upload_missing' },
    ]) {
      world(failedMeta(over));
      const res = await retry();
      expect(res.statusCode).toBe(409);
      expect(bodyOf(res)).toMatchObject({ details: { reason: 'import_not_retryable' } });
    }
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-126] [NFR-011] the monthly quota reached is 409 LIMIT_REACHED monthly_imports', async () => {
    ddb.on(TransactWriteCommand).rejects(canceled([{ code: 'None' }, { code: 'ConditionalCheckFailed', item: { importsCounted: 20 } }]));
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({ code: 'LIMIT_REACHED', details: { limit: 'monthly_imports', max: 20 } });
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[NFR-010] another user\'s and a missing import are 404', async () => {
    world(failedMeta({ ownerId: OTHER_SUB }));
    expect((await retry()).statusCode).toBe(404);
    serve(ddb, [profile()]);
    expect((await retry()).statusCode).toBe(404);
  });

  it('[NFR-034] a missing Idempotency-Key is a 400 on the header', async () => {
    expect((await retry({})).statusCode).toBe(400);
  });

  it('[NFR-011] consumes the imports-write-sub scope', async () => {
    await retry();
    const scopes = ddb.commandCalls(UpdateCommand).map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.some((s) => s.includes('imports-write-sub'))).toBe(true);
  });
});
