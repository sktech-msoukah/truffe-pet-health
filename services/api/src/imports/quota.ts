// AI import quota (D22, data-model 007 sections 2.6 and 4.1 steps 2, 7, 9, 10) [FR-126] [NFR-010] [NFR-034].
// `USER#<sub>/QUOTA#<yyyy-mm>`: `importsCounted` (reserve / release), `importsCommitted`, `pages`. Every writer runs in the
// same transaction as the import status change, so the count follows the state. A release is never conditioned on the
// QUOTA item (a failing condition would cancel the status change too); it is made idempotent by `META.quotaReleased`.
// Condition-failure items are read only through `platform/ddb-errors.ts`. No `Scan`; every attribute is aliased.
import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { cancellationReasons, type PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { isTransactionCanceled, transact } from '../pets/common.ts';

export type QuotaTransactItem = NonNullable<Parameters<typeof transact>[0]>[number];

export const QUOTA_ENTITY_TYPE = 'AiQuotaUsage';
const RETENTION_AFTER_MONTH_SECONDS = 400 * 86_400;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** `yyyy-mm` of `now` in the owner's time zone (the month of a reservation, D22). */
export const quotaMonthOf = (timeZone: string, now: Date): string =>
  todayInZone(timeZone, now).slice(0, 7);

/** Epoch seconds at which the item expires: the end of the month (UTC) plus 400 days. */
export function quotaExpiresAt(month: string): number {
  const m = MONTH.exec(month);
  if (m === null) throw new TypeError('invalid quota month');
  const monthEnd = Date.UTC(Number(m[1]), Number(m[2]), 1) / 1000;
  return monthEnd + RETENTION_AFTER_MONTH_SECONDS;
}

export interface QuotaUsage {
  importsCounted: number;
  importsCommitted: number;
  pages: number;
}

const nonNegative = (v: unknown): number => (typeof v === 'number' && v > 0 ? v : 0);

/** Counters of a stored `AiQuotaUsage` item, clamped at 0 (a support reset can leave a release at -1, data-model 2.6). */
export const usageOf = (item: PlainItem | undefined): QuotaUsage => ({
  importsCounted: nonNegative(item?.importsCounted),
  importsCommitted: nonNegative(item?.importsCommitted),
  pages: nonNegative(item?.pages),
});

/** `GetItem` of the month's usage (0 everywhere when absent). */
export async function getQuotaUsage(
  sub: string,
  month: string,
  consistent = true,
): Promise<QuotaUsage> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.aiQuotaUsage(sub, month),
      ConsistentRead: consistent,
    }),
  );
  return usageOf(out.Item);
}

const baseNames = {
  '#et': 'entityType',
  '#exp': 'expiresAt',
  '#upd': 'updatedAt',
} as const;

function quotaUpdate(input: {
  sub: string;
  month: string;
  now: Date;
  add: string;
  names: Record<string, string>;
  values: Record<string, unknown>;
  condition?: string;
}): QuotaTransactItem {
  return {
    Update: {
      TableName: mainTableName(),
      Key: keys.aiQuotaUsage(input.sub, input.month),
      UpdateExpression: `SET #et = if_not_exists(#et, :et), #exp = if_not_exists(#exp, :exp), #upd = :now ADD ${input.add}`,
      ExpressionAttributeNames: { ...baseNames, ...input.names },
      ExpressionAttributeValues: {
        ':et': QUOTA_ENTITY_TYPE,
        ':exp': quotaExpiresAt(input.month),
        ':now': input.now.toISOString(),
        ...input.values,
      },
      ...(input.condition !== undefined && {
        ConditionExpression: input.condition,
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
      }),
    },
  };
}

/** Reserve one import under `limit` (submit, retry from `failed`): `importsCounted < :limit` or absent. */
export const reserveQuotaItem = (input: {
  sub: string;
  month: string;
  limit: number;
  now: Date;
}): QuotaTransactItem =>
  quotaUpdate({
    ...input,
    add: '#counted :one',
    names: { '#counted': 'importsCounted' },
    values: { ':one': 1, ':limit': input.limit },
    condition: 'attribute_not_exists(#counted) OR #counted < :limit',
  });

/**
 * Commit at finalise. `firstCommit` (META has no `quotaCommitted`): `importsCommitted + 1` and `pages`; a later finalise
 * after a retry of a `partially_completed` import adds only the new pages.
 */
export const commitQuotaItem = (input: {
  sub: string;
  month: string;
  pages: number;
  firstCommit: boolean;
  now: Date;
}): QuotaTransactItem =>
  quotaUpdate({
    ...input,
    add: input.firstCommit ? '#committed :one, #pages :pages' : '#pages :pages',
    names: {
      '#pages': 'pages',
      ...(input.firstCommit && { '#committed': 'importsCommitted' }),
    },
    values: { ':pages': input.pages, ...(input.firstCommit && { ':one': 1 }) },
  });

/** Release one reservation: unconditioned (data-model 2.6). The caller guards it with `META.quotaReleased`. */
export const releaseQuotaItem = (input: {
  sub: string;
  month: string;
  now: Date;
}): QuotaTransactItem =>
  quotaUpdate({
    ...input,
    add: '#counted :minusOne',
    names: { '#counted': 'importsCounted' },
    values: { ':minusOne': -1 },
  });

/**
 * True when a retry must reserve again: only a stored `failed` import whose reservation was released (`quotaReleased`) or
 * never made (failed at submit with `upload_missing`: no `quotaMonth`). `partially_completed` and a derived timeout
 * (stored `queued`/`processing`) still hold their reservation: re-reserving would count the import twice (T002 10.5).
 */
export const needsReservation = (meta: PlainItem): boolean =>
  meta.status === 'failed' && (meta.quotaReleased === true || meta.quotaMonth === undefined);

/** True when a discard from the stored status must release the reservation (CL-25: only `queued` / `processing`). */
export const discardReleasesQuota = (meta: PlainItem): boolean =>
  (meta.status === 'queued' || meta.status === 'processing') &&
  meta.quotaReleased !== true &&
  meta.quotaCommitted !== true &&
  typeof meta.quotaMonth === 'string';

/**
 * Stand-alone idempotent release (D22, `quotaReleased`): one transaction [META `SET quotaReleased` with
 * `attribute_not_exists(quotaReleased)`, QUOTA `ADD importsCounted -1`]. A second call fails the META condition, the whole
 * transaction is cancelled and nothing is decremented. Returns whether this call released.
 */
export async function releaseImportQuota(input: {
  sub: string;
  importId: string;
  month: string;
  now: Date;
}): Promise<{ released: boolean }> {
  try {
    await transact([
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.import(input.importId),
          UpdateExpression: 'SET #released = :true',
          ConditionExpression:
            'attribute_exists(PK) AND #owner = :sub AND attribute_not_exists(#released)',
          ExpressionAttributeNames: { '#released': 'quotaReleased', '#owner': 'ownerId' },
          ExpressionAttributeValues: { ':true': true, ':sub': input.sub },
        },
      },
      releaseQuotaItem(input),
    ]);
    return { released: true };
  } catch (err) {
    if (
      isTransactionCanceled(err) &&
      cancellationReasons(err)[0]?.code === 'ConditionalCheckFailed'
    ) {
      return { released: false };
    }
    throw err;
  }
}
