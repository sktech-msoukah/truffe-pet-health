// Allowance and pause (008 CL-01, CL-02, CL-04; plan D5, D6) [US-050] [US-067] [FR-148] [FR-149] [FR-197].
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAiConfigCache } from '../ai-config/read.ts';
import {
  assertAiNotPaused,
  assertCanStartAi,
  computeAllowance,
  firstDayOfNextMonth,
  readAllowanceInputs,
  resetsOnOf,
  resumesOnOf,
} from './allowance.ts';
import {
  SUB,
  aiConfigItem,
  profile,
  quotaItem,
  serve,
  setupRouterTest,
  spendItem,
  teardownRouterTest,
} from './routes/test-helpers.ts';

const ddb = mockClient(DynamoDBDocumentClient);

beforeEach(() => {
  ddb.reset();
  setupRouterTest();
  resetAiConfigCache();
});
afterEach(() => {
  teardownRouterTest();
});

const allowanceAt = async (now: Date, items: Parameters<typeof serve>[1]) => {
  serve(ddb, items);
  return computeAllowance(await readAllowanceInputs(SUB, now));
};
const NOW = new Date('2026-12-26T09:00:00.000Z');

describe('month arithmetic', () => {
  it('[FR-148] the first day of the next month, 31 December to 1 January', () => {
    expect(firstDayOfNextMonth('2026-11')).toBe('2026-12-01');
    expect(firstDayOfNextMonth('2026-12')).toBe('2027-01-01');
    expect(() => firstDayOfNextMonth('2026-13')).toThrow(TypeError);
  });

  it('[FR-148] resetsOn follows the owner zone: Europe/Paris around the month boundary', () => {
    expect(resetsOnOf('Europe/Paris', new Date('2026-11-30T22:30:00Z'))).toBe('2026-12-01');
    // 23:30Z is already 00:30 on 1 December in Paris: the quota month is December (matches T017)
    expect(resetsOnOf('Europe/Paris', new Date('2026-11-30T23:30:00Z'))).toBe('2027-01-01');
    // summer time (UTC+2): 22:30Z on 30 June is 00:30 on 1 July
    expect(resetsOnOf('Europe/Paris', new Date('2026-06-30T22:30:00Z'))).toBe('2026-08-01');
  });

  it('[FR-148] [FR-149] Pacific/Auckland is in January while UTC is still in December', () => {
    const t = new Date('2026-12-31T11:30:00Z');
    expect(resetsOnOf('Pacific/Auckland', t)).toBe('2027-02-01');
    expect(resumesOnOf(t)).toBe('2027-01-01');
  });
});

describe('computeAllowance', () => {
  it('[FR-148] [US-050] 18 of 20 used: 2 left, reset on the first of next month, not paused', async () => {
    const out = await allowanceAt(NOW, [
      profile(),
      quotaItem(18),
      aiConfigItem({ monthlyImportQuota: 20 }),
    ]);
    expect(out).toEqual({
      monthlyQuota: 20,
      used: 18,
      remaining: 2,
      resetsOn: '2027-01-01',
      aiPaused: false,
      pause: null,
      limits: { maxFiles: 10, maxPages: 30 },
    });
  });

  it('[FR-148] [US-050] 20 of 20 used: nothing left, and assertCanStartAi gives 409 monthly_imports with used and resetsOn', async () => {
    const out = await allowanceAt(NOW, [
      profile(),
      quotaItem(20),
      aiConfigItem({ monthlyImportQuota: 20 }),
    ]);
    expect(out.remaining).toBe(0);
    expect(() => assertCanStartAi(out)).toThrowError(
      expect.objectContaining({
        code: 'LIMIT_REACHED',
        details: { limit: 'monthly_imports', max: 20, used: 20, resetsOn: '2027-01-01' },
      }) as Error,
    );
    expect(() => assertCanStartAi(out, { checkQuota: false })).not.toThrow();
  });

  it('[FR-148] resetsOn is 2026-12-01 for Europe/Paris just before the month boundary', async () => {
    const out = await allowanceAt(new Date('2026-11-30T22:30:00Z'), [
      profile(),
      quotaItem(20, '2026-11'),
      aiConfigItem({ monthlyImportQuota: 20 }),
    ]);
    expect(out).toMatchObject({ used: 20, remaining: 0, resetsOn: '2026-12-01' });
  });

  it('[FR-148] the quota month of a Pacific/Auckland owner is read in their zone', async () => {
    const out = await allowanceAt(new Date('2026-12-31T11:30:00Z'), [
      profile({ timeZone: 'Pacific/Auckland' }),
      quotaItem(4, '2027-01'),
      quotaItem(19, '2026-12'),
    ]);
    expect(out).toMatchObject({ used: 4, resetsOn: '2027-02-01' });
  });

  it('[FR-197] [FR-148] a quota lowered below the usage leaves 0 remaining, never negative', async () => {
    const out = await allowanceAt(NOW, [
      profile(),
      quotaItem(12),
      aiConfigItem({ monthlyImportQuota: 10 }),
    ]);
    expect(out).toMatchObject({ monthlyQuota: 10, used: 12, remaining: 0 });
  });

  it('[FR-148] a support reset that left -1 reads as 0 used', async () => {
    const out = await allowanceAt(NOW, [profile(), quotaItem(-1)]);
    expect(out.used).toBe(0);
  });

  it('[FR-149] [US-067] spend at the cap: paused, resumes on the first day of the next UTC month', async () => {
    const out = await allowanceAt(NOW, [
      profile(),
      aiConfigItem({ spendCapMicroUsd: 100_000 }),
      spendItem(100_000),
    ]);
    expect(out.aiPaused).toBe(true);
    expect(out.pause).toEqual({ reason: 'spend_cap', resumesOn: '2027-01-01' });
    expect(() => assertAiNotPaused(out)).toThrowError(
      expect.objectContaining({
        code: 'LIMIT_REACHED',
        details: { limit: 'ai_spend_cap', resumesOn: '2027-01-01' },
      }) as Error,
    );
  });

  it('[FR-149] spend under the cap is not paused; a new month starts at 0 spend', async () => {
    const under = await allowanceAt(NOW, [
      profile(),
      aiConfigItem({ spendCapMicroUsd: 100_000 }),
      spendItem(99_999),
    ]);
    expect(under.aiPaused).toBe(false);
    // the previous month's counter is not read in January (UTC)
    const jan = await allowanceAt(new Date('2027-01-01T00:10:00Z'), [
      profile(),
      aiConfigItem({ spendCapMicroUsd: 100_000 }),
      spendItem(500_000, '2026-12'),
    ]);
    expect(jan.aiPaused).toBe(false);
  });

  it('[FR-149] [FR-197] a cap of 0 pauses at once, with no resumesOn', async () => {
    const out = await allowanceAt(NOW, [profile(), aiConfigItem({ spendCapMicroUsd: 0 })]);
    expect(out.pause).toEqual({ reason: 'spend_cap' });
    expect(() => assertAiNotPaused(out)).toThrowError(
      expect.objectContaining({ details: { limit: 'ai_spend_cap' } }) as Error,
    );
  });

  it('[FR-197] the configured file limits are returned', async () => {
    const out = await allowanceAt(NOW, [
      profile(),
      aiConfigItem({ fileLimits: { maxFiles: 4, maxPages: 12 } }),
    ]);
    expect(out.limits).toEqual({ maxFiles: 4, maxPages: 12 });
  });

  it('[FR-148] absent CONFIG#ai: the deploy defaults (quota 20, version 0)', async () => {
    const out = await allowanceAt(NOW, [profile()]);
    expect(out).toMatchObject({ monthlyQuota: 20, used: 0, remaining: 20, aiPaused: false });
  });

  it('[NFR-010] [SC-008-002] reads are strongly consistent: 4 GetItems, none eventually consistent', async () => {
    serve(ddb, [profile()]);
    await readAllowanceInputs(SUB, NOW);
    const gets = ddb.commandCalls(GetCommand).map((c) => c.args[0].input);
    expect(gets).toHaveLength(4);
    expect(gets.every((g) => g.ConsistentRead === true)).toBe(true);
    expect(gets.map((g) => g.Key?.PK as unknown)).toEqual(
      expect.arrayContaining([`USER#${SUB}`, 'CONFIG#ai', 'AISPEND#2026-12']),
    );
  });
});
