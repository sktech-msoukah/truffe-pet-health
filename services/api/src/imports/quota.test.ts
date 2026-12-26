// Tests of the AI import quota (D22) [FR-126] [NFR-010] [NFR-034].
/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- untyped transaction items and mock inputs */
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setTransactSleep } from '../pets/common.ts';
import { canceled, SUB } from '../pets/test-helpers.ts';
import { expectAllCommandsSafe } from '../test-support/ddb-safe.ts';
import {
  commitQuotaItem,
  discardReleasesQuota,
  getQuotaUsage,
  needsReservation,
  quotaExpiresAt,
  quotaMonthOf,
  releaseImportQuota,
  releaseQuotaItem,
  reserveQuotaItem,
  usageOf,
} from './quota.ts';

const ddb = mockClient(DynamoDBDocumentClient);
const IMPORT = '3H4J5K6M7N8P9Q0R1S2T3V4W5X';
const NOW = new Date('2026-12-26T09:00:00.000Z');

afterEach(() => expectAllCommandsSafe(ddb));
beforeEach(() => {
  ddb.reset();
  process.env.MAIN_TABLE_NAME = 'main';
  setTransactSleep(() => Promise.resolve());
});

describe('[NFR-010] month and counters', () => {
  it('[NFR-010] the month follows the owner zone and the item lives until month end plus 400 days', () => {
    expect(quotaMonthOf('Pacific/Auckland', new Date('2026-12-31T20:00:00.000Z'))).toBe('2027-01');
    expect(quotaMonthOf('Europe/Paris', new Date('2026-12-31T20:00:00.000Z'))).toBe('2026-12');
    expect(quotaExpiresAt('2026-12')).toBe(Date.UTC(2027, 0, 1) / 1000 + 400 * 86_400);
    expect(() => quotaExpiresAt('2026-13')).toThrow(TypeError);
  });

  it('[NFR-010] readers clamp at zero (a reset can leave -1)', async () => {
    expect(usageOf({ importsCounted: -1, importsCommitted: 2 })).toEqual({
      importsCounted: 0,
      importsCommitted: 2,
      pages: 0,
    });
    ddb.on(GetCommand).resolves({ Item: { importsCounted: 3, pages: 9 } });
    expect(await getQuotaUsage(SUB, '2026-12')).toEqual({
      importsCounted: 3,
      importsCommitted: 0,
      pages: 9,
    });
    ddb.on(GetCommand).resolves({});
    expect((await getQuotaUsage(SUB, '2026-12')).importsCounted).toBe(0);
  });
});

describe('[NFR-010] transaction items', () => {
  it('[NFR-010] reserve is conditioned on the limit and creates the item with its expiry', () => {
    const u = reserveQuotaItem({ sub: SUB, month: '2026-12', limit: 5, now: NOW }).Update!;
    expect(u.ConditionExpression).toBe('attribute_not_exists(#counted) OR #counted < :limit');
    expect(u.UpdateExpression).toContain('#exp = if_not_exists(#exp, :exp)');
    expect(u.UpdateExpression).toContain('#et = if_not_exists(#et, :et)');
    expect(u.ExpressionAttributeValues).toMatchObject({
      ':et': 'AiQuotaUsage',
      ':limit': 5,
      ':one': 1,
    });
  });

  it('[NFR-010] commit counts the import once, a later commit only the new pages', () => {
    const first = commitQuotaItem({
      sub: SUB,
      month: '2026-12',
      pages: 4,
      firstCommit: true,
      now: NOW,
    }).Update!;
    expect(first.UpdateExpression).toContain('ADD #committed :one, #pages :pages');
    const later = commitQuotaItem({
      sub: SUB,
      month: '2026-12',
      pages: 2,
      firstCommit: false,
      now: NOW,
    }).Update!;
    expect(later.UpdateExpression).toContain('ADD #pages :pages');
    expect(later.UpdateExpression).not.toContain('#committed');
    expect(later.ExpressionAttributeNames).not.toHaveProperty('#committed');
  });

  it('[NFR-010] release is never conditioned on the QUOTA item', () => {
    const u = releaseQuotaItem({ sub: SUB, month: '2026-12', now: NOW }).Update!;
    expect(u.ConditionExpression).toBeUndefined();
    expect(u.ExpressionAttributeValues).toMatchObject({ ':minusOne': -1 });
  });
});

describe('[NFR-010] idempotent release (quotaReleased)', () => {
  it('[NFR-010] releasing twice decrements once', async () => {
    let counted = 2;
    let released = false;
    ddb.on(TransactWriteCommand).callsFake((input) => {
      const [meta, quota] = input.TransactItems;
      expect(meta.Update.ConditionExpression).toContain('attribute_not_exists(#released)');
      if (released) throw canceled([{ code: 'ConditionalCheckFailed' }, { code: 'None' }]);
      released = true;
      counted += quota.Update.ExpressionAttributeValues[':minusOne'];
      return {};
    });
    const args = { sub: SUB, importId: IMPORT, month: '2026-12', now: NOW };
    expect(await releaseImportQuota(args)).toEqual({ released: true });
    expect(await releaseImportQuota(args)).toEqual({ released: false });
    expect(counted).toBe(1);
  });

  it('[NFR-034] another failure is not hidden', async () => {
    ddb.on(TransactWriteCommand).rejects(new Error('boom'));
    await expect(
      releaseImportQuota({ sub: SUB, importId: IMPORT, month: '2026-12', now: NOW }),
    ).rejects.toThrow('boom');
  });
});

describe('[FR-133] reservation rules', () => {
  it('[FR-133] only a stored failed import whose reservation is released or never made re-reserves', () => {
    expect(needsReservation({ status: 'failed', quotaReleased: true, quotaMonth: '2026-12' })).toBe(
      true,
    );
    expect(needsReservation({ status: 'failed' })).toBe(true);
    expect(needsReservation({ status: 'failed', quotaMonth: '2026-12' })).toBe(false);
    expect(
      needsReservation({
        status: 'partially_completed',
        quotaCommitted: true,
        quotaMonth: '2026-12',
      }),
    ).toBe(false);
    expect(needsReservation({ status: 'processing', quotaMonth: '2026-12' })).toBe(false);
  });

  it('[FR-134] a discard releases only from stored queued or processing that still hold the count (CL-25)', () => {
    const held = { quotaMonth: '2026-12' };
    expect(discardReleasesQuota({ status: 'queued', ...held })).toBe(true);
    expect(discardReleasesQuota({ status: 'processing', ...held })).toBe(true);
    expect(
      discardReleasesQuota({ status: 'ready_for_review', ...held, quotaCommitted: true }),
    ).toBe(false);
    expect(discardReleasesQuota({ status: 'draft' })).toBe(false);
    expect(discardReleasesQuota({ status: 'failed', quotaReleased: true, ...held })).toBe(false);
    expect(discardReleasesQuota({ status: 'queued', quotaReleased: true, ...held })).toBe(false);
  });
});
