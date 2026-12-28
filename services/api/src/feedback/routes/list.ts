// `GET /v1/admin/feedback` (008, CL-20; D13, data-model 008 AP-42) [US-072] [FR-212] [NFR-013]: the support inbox, newest
// first, `status` and `category` filters, signed cursor. Roles `support`, `admin`, `rules-editor` (staff guard, 404 otherwise); a
// rules editor alone is forced to `rule_error` (another category answers an empty page). The index is KEYS_ONLY, so:
//   - no category: `Query GSI2 Limit = limit`, one `BatchGetItem` of those keys; the cursor is the index `LastEvaluatedKey`;
//   - a category: `Limit 100` per call, the category segment of `GSI2SK` matched in memory on the keys, at most 3 index calls,
//     stop at `limit` matches, one `BatchGetItem` of the matches only; the cursor is the keys of the last match when the
//     page was cut inside an index page, else the `LastEvaluatedKey`.
// Base items are re-checked: absent (purged), expired or of another status (GSI2 lag after a resolve) are dropped.
// Inbox reads are not audited (no target). Logs: counts only.
import {
  FeedbackListQuerySchema,
  FeedbackPageSchema,
  type FeedbackListQuery,
  type FeedbackSummary,
} from '@truffe-pet-health/shared/api/feedback';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from '@truffe-pet-health/shared/account/limits';
import { isExpired } from '@truffe-pet-health/shared/model/keys';
import { decodeCursor, encodeCursor } from '../../platform/cursor.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route, type RateLimitOptions } from '../../platform/middleware/index.ts';
import { asRoles, feedbackNow, guarded, seesAllCategories } from '../common.ts';
import {
  batchGetFeedback,
  categoryOfIndexKey,
  queryFeedbackIndex,
  type IndexKey,
} from '../repository.ts';
import { toSummary } from '../view.ts';

/** `Limit` of one index call when filtering by category. */
export const INDEX_PAGE_WITH_CATEGORY = 100;
/** Index calls per request when filtering by category (AP-11 internal loop bound). */
export const MAX_INDEX_CALLS = 3;

export const STAFF_READ_RATE_LIMIT: readonly RateLimitOptions[] = [
  { scope: ACCOUNT_RATE_SCOPES.adminRead, key: 'sub', ...ACCOUNT_LIMITS.adminRead },
];

const keyOfCursor = (k: IndexKey): Record<string, unknown> => ({
  PK: k.PK,
  SK: k.SK,
  GSI2PK: k.GSI2PK,
  GSI2SK: k.GSI2SK,
});

interface Selection {
  keys: IndexKey[];
  nextKey: Record<string, unknown> | undefined;
}

async function selectKeys(input: {
  status: FeedbackListQuery['status'];
  category: string | undefined;
  limit: number;
  startKey: Record<string, unknown> | undefined;
}): Promise<Selection> {
  if (input.category === undefined) {
    const page = await queryFeedbackIndex({
      status: input.status,
      limit: input.limit,
      startKey: input.startKey,
    });
    return { keys: page.keys, nextKey: page.lastKey };
  }
  const matches: IndexKey[] = [];
  let startKey = input.startKey;
  for (let call = 0; call < MAX_INDEX_CALLS; call += 1) {
    const page = await queryFeedbackIndex({
      status: input.status,
      limit: INDEX_PAGE_WITH_CATEGORY,
      startKey,
    });
    for (const [i, key] of page.keys.entries()) {
      if (categoryOfIndexKey(key) !== input.category) continue;
      matches.push(key);
      if (matches.length === input.limit) {
        const lastOfPage = i === page.keys.length - 1;
        // Cut inside an index page: continue after this match; at the page end: after the page's own last key.
        return { keys: matches, nextKey: lastOfPage ? page.lastKey : keyOfCursor(key) };
      }
    }
    startKey = page.lastKey;
    if (startKey === undefined) return { keys: matches, nextKey: undefined };
  }
  return { keys: matches, nextKey: startKey };
}

export const getFeedbackList = route<undefined, FeedbackListQuery>(
  {
    staff: { roles: ['support', 'admin', 'rules-editor'] },
    schemas: { query: FeedbackListQuerySchema },
    rateLimit: STAFF_READ_RATE_LIMIT,
  },
  async ({ query, context, correlationId }) =>
    guarded(
      correlationId,
      async () => {
        const now = feedbackNow();
        const roles = asRoles(context.staffRoles);
        const forced = seesAllCategories(roles) ? undefined : 'rule_error';
        if (forced !== undefined && query.category !== undefined && query.category !== forced) {
          return json(200, parseResponseBody(FeedbackPageSchema, { items: [] }), { correlationId });
        }
        const category = forced ?? query.category;
        const fingerprint = `feedback-list:${query.status}:${category ?? '*'}`;
        const startKey =
          query.cursor === undefined
            ? undefined
            : await decodeCursor(query.cursor, {
                q: fingerprint,
                partitionKey: `FEEDBACK#${query.status}`,
              });

        const selected = await selectKeys({
          status: query.status,
          category,
          limit: query.limit,
          startKey,
        });
        const found = await batchGetFeedback(selected.keys);
        const items: FeedbackSummary[] = [];
        for (const key of selected.keys) {
          const item: PlainItem | undefined = found.get(`${key.PK}|${key.SK}`);
          if (item?.status !== query.status) continue;
          if (isExpired(typeof item.expiresAt === 'number' ? item.expiresAt : undefined, now))
            continue;
          if (category !== undefined && item.category !== category) continue;
          items.push(toSummary(item, now));
        }
        const nextCursor =
          selected.nextKey === undefined
            ? undefined
            : await encodeCursor({ q: fingerprint, k: selected.nextKey });
        logger.info('feedback inbox read', {
          event: 'FeedbackListed',
          correlationId,
          returned: items.length,
          examined: selected.keys.length,
          filtered: category !== undefined,
        });
        return json(
          200,
          parseResponseBody(FeedbackPageSchema, {
            items,
            ...(nextCursor !== undefined && { nextCursor }),
          }),
          { correlationId },
        );
      },
      'feedback.list',
    ),
);
