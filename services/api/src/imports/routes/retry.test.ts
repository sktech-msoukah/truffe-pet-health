// `POST /v1/imports/{importId}/retry` [US-046] [FR-133] [FR-126] [NFR-010] [NFR-011] (CL-26).
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-assignment -- untyped mock inputs */
import { DynamoDBDocumentClient, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, type vi } from 'vitest';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { resetAiConfigCache } from '../../ai-config/read.ts';
import { expectAllCommandsSafe } from '../../test-support/ddb-safe.ts';
import { handler } from '../handler.ts';
import {
  FILE1,
  IMPORT,
  aiConfigItem,
  OTHER_SUB,
  canceled,
  fileItem,
  idemKey,
  makeCall,
  metaItem,
  nonRateUpdates,
  petMeta,
  PET as PET_ID,
  profile,
  proposalItem,
  serve,
  setupRouterTest,
  spendItem,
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
  metaItem({
    status: 'failed',
    reason: 'all_files_failed',
    quotaReleased: true,
    quotaCommitted: undefined,
    lastProgressAt: FRESH,
    version: 6,
    ...over,
  });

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
    store.set(`IMPORT#${IMPORT}|META`, {
      ...store.get(`IMPORT#${IMPORT}|META`),
      status: 'queued',
      version: 7,
      lastProgressAt: FRESH,
    });
    return {};
  });
};

beforeEach(() => {
  ddb.reset();
  invoker = setupRouterTest().invoker;
  resetAiConfigCache();
  world(failedMeta());
});
afterEach(() => {
  expectAllCommandsSafe(ddb);
  teardownRouterTest();
});

describe('POST /v1/imports/{importId}/retry: stuck files and replays (CR-007-01, CR-007-14)', () => {
  const stuck = (over: Record<string, unknown> = {}) =>
    world(
      metaItem({
        status: 'processing',
        filesPending: 1,
        lastProgressAt: '2026-12-26T08:00:00.000Z',
        quotaCommitted: undefined,
        version: 6,
        ...over,
      }),
      [fileItem({ SK: `FILE#${FILE1}`, status: 'checking', reason: undefined })],
    );

  it('[FR-133] [US-046] a file stuck checking past the grace is ended upload_missing and leaves filesPending, then the worker is triggered', async () => {
    stuck();
    store.set(`IMPORT#${IMPORT}|FILE#${FILE1}`, fileItem({ status: 'checking' }));
    const res = await retry();
    expect(res.statusCode).toBe(200);
    const txs = ddb
      .commandCalls(TransactWriteCommand)
      .map((c) => c.args[0].input.TransactItems as any[]);
    expect(txs).toHaveLength(2);
    expect(txs[1]).toHaveLength(2);
    expect(txs[1]![0].Update.ExpressionAttributeValues).toMatchObject({
      ':reason': 'upload_missing',
    });
    expect(txs[1]![1].Update.ExpressionAttributeValues[':minusOne']).toBe(-1);
  });

  it('[FR-133] a file still within the 10-minute grace is left alone', async () => {
    stuck({ submittedAt: '2026-12-26T08:55:00.000Z', lastProgressAt: '2026-12-26T08:00:00.000Z' });
    store.set(`IMPORT#${IMPORT}|FILE#${FILE1}`, fileItem({ status: 'uploading' }));
    expect((await retry()).statusCode).toBe(200);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);
  });

  it('[FR-133] a file that completed in the meantime (the transaction is cancelled) is not an error', async () => {
    stuck();
    store.set(`IMPORT#${IMPORT}|FILE#${FILE1}`, fileItem({ status: 'checking' }));
    let n = 0;
    ddb.on(TransactWriteCommand).callsFake(() => {
      n += 1;
      if (n === 2) throw canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]);
      store.set(`IMPORT#${IMPORT}|META`, {
        ...store.get(`IMPORT#${IMPORT}|META`),
        status: 'queued',
        version: 7,
        lastProgressAt: FRESH,
      });
      return {};
    });
    expect((await retry()).statusCode).toBe(200);
  });

  it('[FR-133] CR-007-19: the stale-file transaction only takes a checking file whose claim is older than 150 s', async () => {
    stuck();
    store.set(
      `IMPORT#${IMPORT}|FILE#${FILE1}`,
      fileItem({ status: 'checking', checkingAt: '2026-12-26T08:59:30.000Z' }),
    );
    await retry();
    const tx = ddb.commandCalls(TransactWriteCommand)[1]!.args[0].input.TransactItems as any[];
    expect(tx[0].Update.ConditionExpression).toContain('#checkingAt < :stale');
    expect(tx[0].Update.ExpressionAttributeValues[':stale']).toBe('2026-12-26T08:57:30.000Z');
  });

  it('[FR-133] CR-007-21: a resend after a retry that died after the status change finishes the stale files and triggers the worker', async () => {
    world(
      failedMeta({ status: 'queued', lastProgressAt: FRESH, reason: undefined, filesPending: 0 }),
    );
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(invoker).toHaveBeenCalledTimes(1);
    expect(invoker).toHaveBeenCalledWith({ importId: IMPORT, continuation: 0 });
  });

  it('[FR-133] CR-007-27: a resend while queued and not triggered redoes the failed-page reset and the file requeue', async () => {
    world(
      failedMeta({ status: 'queued', lastProgressAt: FRESH, reason: undefined, filesPending: 0 }),
    );
    await retry();
    const ups = nonRateUpdates(ddb);
    expect(ups.some((u) => u.Key.SK === `PAGE#${FILE1}#001`)).toBe(true);
    expect(ups.some((u) => u.Key.SK === `FILE#${FILE1}`)).toBe(true);
    expect(invoker).toHaveBeenCalledTimes(1);
  });

  it('[FR-133] CR-007-27: a resend while a run is active (triggeredAt set) touches no page', async () => {
    world(
      failedMeta({
        status: 'queued',
        lastProgressAt: FRESH,
        reason: undefined,
        triggeredAt: FRESH,
      }),
    );
    await retry();
    expect(nonRateUpdates(ddb).some((u) => String(u.Key.SK).startsWith('PAGE#'))).toBe(false);
  });

  it('[NFR-010] a resend of a retry that already worked answers the current view, not 409', async () => {
    world(failedMeta({ status: 'queued', lastProgressAt: FRESH, reason: undefined }));
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ status: 'queued' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });
});

describe('POST /v1/imports/{importId}/retry', () => {
  it('[FR-133] [US-046] a failed import is queued again: META + quota reserve in one transaction, only failed pages reset, failed files requeued, one trigger', async () => {
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(bodyOf(res)).toMatchObject({ status: 'queued', version: 7 });
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(2);
    expect(tx[0].Update.ExpressionAttributeValues).toMatchObject({
      ':queued': 'queued',
      ':from': 'failed',
      ':v': 6,
      ':month': '2026-12',
    });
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

  it('[FR-133] [R-32] a partially completed import with owner work is refused 409 review_in_progress, nothing written', async () => {
    const cases: [string, Record<string, unknown>[], Record<string, unknown>][] = [
      ['a decision', [proposalItem({ decision: 'accepted' })], {}],
      ['an edit', [proposalItem({ edited: { batch: 'X' } })], {}],
      ['an acknowledgement', [proposalItem({ acknowledged: ['batch'] })], {}],
      ['a duplicateAction patch', [proposalItem({ version: 2, duplicateAction: 'merge' })], {}],
      [
        'a group assigned by the owner (even to the matched pet)',
        [proposalItem()],
        {
          groups: [
            {
              groupId: 'g1',
              assignment: { kind: 'pet', petId: PET_ID },
              matchedPetId: PET_ID,
              assignedBy: 'owner',
            },
          ],
        },
      ],
      [
        'a resolved mismatch',
        [proposalItem()],
        { groups: [{ groupId: 'g1', mismatch: { resolution: 'new_pet' } }] },
      ],
    ];
    for (const [, props, metaOver] of cases) {
      world(metaItem({ status: 'partially_completed', lastProgressAt: FRESH, ...metaOver }), props);
      const res = await retry();
      expect(res.statusCode).toBe(409);
      expect(bodyOf(res)).toMatchObject({
        code: 'RESOURCE_READ_ONLY',
        details: { reason: 'review_in_progress' },
      });
    }
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(nonRateUpdates(ddb)).toHaveLength(0);
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[FR-133] [R-32] CR-007-22: an automatic assignment is not owner work, even when it differs from the matched pet', async () => {
    world(
      metaItem({
        status: 'partially_completed',
        lastProgressAt: FRESH,
        groups: [
          {
            groupId: 'g1',
            assignment: { kind: 'pet', petId: PET_ID },
            matchedPetId: 'MATCHEDOTHER',
          },
        ],
      }),
      [proposalItem()],
    );
    const res = await retry();
    expect(res.statusCode).toBe(200);
  });

  it('[FR-133] a stuck import (no progress for 20 minutes, stored processing) is retried without a second reservation', async () => {
    world(
      metaItem({
        status: 'processing',
        lastProgressAt: '2026-12-26T08:00:00.000Z',
        quotaCommitted: undefined,
        version: 6,
      }),
    );
    const res = await retry();
    expect(res.statusCode).toBe(200);
    const tx = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];
    expect(tx).toHaveLength(1);
    expect(tx[0].Update.ExpressionAttributeValues[':from']).toBe('processing');
  });

  it('[FR-133] ready, in-flight, confirmed and upload_missing imports are not retryable', async () => {
    for (const over of [
      { status: 'ready_for_review' },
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
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'None' },
          { code: 'ConditionalCheckFailed', item: { importsCounted: 20 } },
        ]),
      );
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      code: 'LIMIT_REACHED',
      details: { limit: 'monthly_imports', max: 20 },
    });
    expect(invoker).not.toHaveBeenCalled();
  });

  it("[NFR-010] another user's and a missing import are 404", async () => {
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
    const scopes = ddb
      .commandCalls(UpdateCommand)
      .map((c) => (c.args[0].input.Key as any).PK as string);
    expect(scopes.some((s) => s.includes('imports-write-sub'))).toBe(true);
  });
});

describe('POST /retry with the 008 runtime configuration (CL-02, CL-04, CL-14)', () => {
  const tx = (): any[] =>
    ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems as any[];

  it('[FR-149] [US-067] a failed import is refused while paused: 409 ai_spend_cap, nothing written', async () => {
    world(failedMeta(), [aiConfigItem({ spendCapMicroUsd: 10_000 }), spendItem(10_001)]);
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect(bodyOf(res)).toMatchObject({
      details: { limit: 'ai_spend_cap', resumesOn: '2027-01-01' },
    });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(invoker).not.toHaveBeenCalled();
  });

  it('[FR-149] [FR-133] a partially completed import is refused while paused too (every retry is new AI work)', async () => {
    world(metaItem({ status: 'partially_completed', lastProgressAt: FRESH, version: 6 }), [
      aiConfigItem({ spendCapMicroUsd: 0 }),
    ]);
    const res = await retry();
    expect(res.statusCode).toBe(409);
    expect((bodyOf(res) as any).details).toEqual({ limit: 'ai_spend_cap' });
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-149] a resend of a retry that already worked answers its view even while paused', async () => {
    world(failedMeta({ status: 'queued', lastProgressAt: FRESH, reason: undefined }), [
      aiConfigItem({ spendCapMicroUsd: 0 }),
    ]);
    const res = await retry();
    expect(res.statusCode).toBe(200);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
  });

  it('[FR-198] [NFR-027] a failed import that reserves again is pinned to the current model, settings and cfg-v<n>; the limit is the configured quota', async () => {
    world(failedMeta(), [aiConfigItem({ version: 4, monthlyImportQuota: 25 })]);
    const res = await retry();
    expect(res.statusCode).toBe(200);
    const v: Record<string, unknown> = tx()[0].Update.ExpressionAttributeValues;
    expect(Object.values(v)).toEqual(
      expect.arrayContaining(['cfg-v4', 'eu.amazon.nova-lite-v1:0', 'fake']),
    );
    expect(tx()[1].Update.ExpressionAttributeValues[':limit']).toBe(25);
  });

  it('[FR-198] a partially completed import keeps its pins (no pin attribute is rewritten)', async () => {
    world(metaItem({ status: 'partially_completed', lastProgressAt: FRESH, version: 6 }), [
      aiConfigItem({ version: 4 }),
    ]);
    store.set(`IMPORT#${IMPORT}|PROP#g1#rabies_vaccination#x`, proposalItem());
    await retry();
    const u: { ExpressionAttributeNames: unknown; UpdateExpression: string } = tx()[0].Update;
    expect(JSON.stringify(u.ExpressionAttributeNames)).not.toContain('configVersion');
    expect(u.UpdateExpression).not.toContain('#p0');
  });

  it('[FR-148] [CL-02] the quota refusal carries used and resetsOn', async () => {
    ddb
      .on(TransactWriteCommand)
      .rejects(
        canceled([
          { code: 'None' },
          { code: 'ConditionalCheckFailed', item: { importsCounted: 20 } },
        ]),
      );
    const res = await retry();
    expect(bodyOf(res)).toMatchObject({
      details: { limit: 'monthly_imports', max: 20, used: 20, resetsOn: '2027-01-01' },
    });
  });
});
