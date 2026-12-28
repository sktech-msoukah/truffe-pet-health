// `GET /v1/me/import-allowance` [US-050] [US-067] [FR-148] [FR-149] [NFR-010] (CL-01).
import {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { ImportAllowanceSchema, type ImportAllowance } from '@truffe-pet-health/shared/api/imports';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAiConfigCache } from '../../ai-config/read.ts';
import { bodyOf } from '../../platform/middleware/fixtures.test-helpers.ts';
import { handler } from '../handler.ts';
import {
  aiConfigItem,
  makeCall,
  profile,
  quotaItem,
  serve,
  setupRouterTest,
  spendItem,
  teardownRouterTest,
} from './test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const call = makeCall(handler);
const get = () => call('GET', '/v1/me/import-allowance');

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  resetAiConfigCache();
});
afterEach(() => {
  teardownRouterTest();
});

describe('GET /v1/me/import-allowance', () => {
  it('[FR-148] [US-050] 200 no-store: 18 of 20 used gives 2 left, matching the contract schema', async () => {
    serve(ddb, [profile(), quotaItem(18), aiConfigItem({ monthlyImportQuota: 20 })]);
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const out = bodyOf(res);
    expect(ImportAllowanceSchema.parse(out)).toMatchObject({
      monthlyQuota: 20,
      used: 18,
      remaining: 2,
      resetsOn: '2027-01-01',
      aiPaused: false,
      pause: null,
      limits: { maxFiles: 10, maxPages: 30 },
    });
  });

  it('[FR-149] [US-067] paused by the spend cap', async () => {
    serve(ddb, [profile(), aiConfigItem({ spendCapMicroUsd: 1000 }), spendItem(1000)]);
    const out = bodyOf(await get());
    expect(ImportAllowanceSchema.parse(out).pause).toEqual({
      reason: 'spend_cap',
      resumesOn: '2027-01-01',
    });
  });

  it('[NFR-010] reads only: nothing is written, every read is consistent (no cache between requests)', async () => {
    serve(ddb, [profile()]);
    await get();
    serve(ddb, [profile(), aiConfigItem({ monthlyImportQuota: 7 })]);
    const second = bodyOf(await get()) as ImportAllowance;
    expect(second.monthlyQuota).toBe(7);
    const gets = ddb
      .commandCalls(GetCommand)
      .filter((c) => c.args[0].input.Key?.PK === 'CONFIG#ai');
    expect(gets).toHaveLength(2);
    expect(gets.every((g) => g.args[0].input.ConsistentRead === true)).toBe(true);
    expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    expect(
      ddb
        .commandCalls(UpdateCommand)
        .filter((c) => !String(c.args[0].input.Key?.PK).startsWith('RATE#')),
    ).toHaveLength(0);
  });
});
