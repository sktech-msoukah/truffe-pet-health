// Timeline of a pet's health records (CL-12, plan D9; data-model §10.4 and T002 A9) [FR-080] [NFR-001] [NFR-010].
// Query plan: one category -> LSI2 `REC#<category>#<date>#<id>`; several or none -> LSI1 `REC#<date>#<id>` (+ a
// `category IN` filter when a strict subset is asked); text -> one `contains(searchText, :wN)` per normalised word
// (values are bound, so quotes, `%` and `*` are plain text). Newest first, eventually consistent.
// Without a filter one call reads `limit + 1` items; with a filter, `Limit 100` and at most 2 calls (<= 200 evaluated
// items), stopping at `limit` matches. A page cut inside a DynamoDB page gets a cursor built from the keys of the last
// returned match, so the keys are part of the projection. The cursor is signed and bound to caller, pet and filters
// (the NORMALISED `q`). Logs: counts only, never `q` or record texts (CL-21). No `Scan`.
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import type {
  TimelineItem,
  TimelinePage,
  TimelineQuery,
} from '@truffe-pet-health/shared/api/records';
import type { SupportedLang } from '@truffe-pet-health/shared/i18n';
import {
  HEALTH_RECORD_CATEGORIES,
  MAIN_INDEX,
  keys,
  type HealthRecordCategory,
} from '@truffe-pet-health/shared/model/keys';
import { searchWords } from '@truffe-pet-health/shared/records/search';
import { decodeCursor, encodeCursor, type CursorKey } from '../platform/cursor.ts';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { readRecordOwnerContext } from './repository.ts';
import { TITLED_ATTRIBUTES, recordSubtitleText, recordTitleText } from './title-text.ts';

/** `Limit` of a call that carries a filter (A9). */
export const FILTERED_PAGE_LIMIT = 100;
/** Calls per request when a filter is present (A9): at most 200 evaluated items. */
export const FILTERED_MAX_CALLS = 2;

/** Attributes read for a list item (A9): keys for the cursor, then the fields of the item and of its title. */
const PROJECTED = [
  'PK',
  'SK',
  'LSI1SK',
  'LSI2SK',
  'recordId',
  'date',
  'time',
  'status',
  'origin',
  'updatedAt',
  'version',
  'reminderSeriesId',
  'doseSeriesId',
  ...TITLED_ATTRIBUTES,
] as const;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Fingerprint of the route, caller and filters (`q` normalised, never logged). */
export function timelineFingerprint(
  sub: string,
  petId: string,
  query: Pick<TimelineQuery, 'categories' | 'from' | 'to' | 'q'>,
): string {
  const categories = [...(query.categories ?? [])].sort().join(',');
  const q = searchWords(query.q ?? '').join(' ');
  return JSON.stringify([
    'records.timeline',
    sub,
    petId,
    categories,
    query.from ?? '',
    query.to ?? '',
    q,
  ]);
}

interface Plan {
  index: typeof MAIN_INDEX.LSI1 | typeof MAIN_INDEX.LSI2;
  sortAttribute: 'LSI1SK' | 'LSI2SK';
  lower: string;
  upper: string;
  /** Categories to filter on (a strict subset reached through LSI1), else empty. */
  categoryFilter: HealthRecordCategory[];
}

/** Index and sort-key range of the query (dates are inclusive; `~` sorts after every id character). */
function planOf(query: TimelineQuery): Plan {
  const categories = query.categories ?? [];
  const from = query.from ?? '';
  const to = query.to === undefined ? '~' : `${query.to}#~`;
  if (categories.length === 1) {
    const prefix = `REC#${categories[0]}#`;
    return {
      index: MAIN_INDEX.LSI2,
      sortAttribute: 'LSI2SK',
      lower: `${prefix}${from}`,
      upper: `${prefix}${to}`,
      categoryFilter: [],
    };
  }
  const subset = categories.length > 0 && categories.length < HEALTH_RECORD_CATEGORIES.length;
  return {
    index: MAIN_INDEX.LSI1,
    sortAttribute: 'LSI1SK',
    lower: `REC#${from}`,
    upper: `REC#${to}`,
    categoryFilter: subset ? categories : [],
  };
}

interface Filter {
  expression?: string;
  names: Record<string, string>;
  values: Record<string, unknown>;
}

function filterOf(plan: Plan, words: readonly string[]): Filter {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const parts: string[] = [];
  if (plan.categoryFilter.length > 0) {
    names['#category'] = 'category';
    const refs = plan.categoryFilter.map((category, i) => {
      values[`:c${i}`] = category;
      return `:c${i}`;
    });
    parts.push(`#category IN (${refs.join(', ')})`);
  }
  if (words.length > 0) names['#searchText'] = 'searchText';
  words.forEach((word, i) => {
    values[`:w${i}`] = word;
    parts.push(`contains(#searchText, :w${i})`);
  });
  return parts.length === 0
    ? { names, values }
    : { expression: parts.join(' AND '), names, values };
}

/** Timeline item of a stored record (title and subtitle rendered in the account language, R-4). */
export function toTimelineItem(item: PlainItem, lang: SupportedLang): TimelineItem {
  const subtitle = recordSubtitleText(item, lang);
  const time = str(item.time);
  const status = str(item.status);
  return {
    recordId: String(item.recordId),
    category: item.category as TimelineItem['category'],
    date: String(item.date),
    ...(time === undefined ? {} : { time }),
    title: recordTitleText(item, lang),
    ...(subtitle === undefined ? {} : { subtitle }),
    ...(status === undefined ? {} : { status }),
    origin: item.origin === 'ai-import' ? 'ai-import' : 'manual',
    hasReminder: str(item.reminderSeriesId) !== undefined || str(item.doseSeriesId) !== undefined,
    updatedAt: String(item.updatedAt),
    version: Number(item.version),
  };
}

export interface ListTimelineInput {
  sub: string;
  petId: string;
  query: TimelineQuery;
  /** Account language; read from the profile when absent. */
  language?: SupportedLang | undefined;
}

/**
 * One page of the timeline, newest first. A tampered or foreign cursor is `InvalidCursorError` (400 `INVALID_CURSOR`).
 * The pet must already be verified as owned by the caller (`loadOwnedPet`, never cached).
 */
export async function listTimeline(input: ListTimelineInput): Promise<TimelinePage> {
  const { sub, petId, query } = input;
  const limit = query.limit;
  const words = query.q === undefined ? [] : searchWords(query.q);
  const plan = planOf(query);
  const filter = filterOf(plan, words);
  const filtered = filter.expression !== undefined;
  const fingerprint = timelineFingerprint(sub, petId, query);
  const partition = keys.pet(petId).PK;

  let startKey: CursorKey | undefined =
    query.cursor === undefined
      ? undefined
      : await decodeCursor(query.cursor, { q: fingerprint, partitionKey: partition });
  const lang = input.language ?? (await readRecordOwnerContext(sub)).language;

  const names: Record<string, string> = { '#sort': plan.sortAttribute, ...filter.names };
  const projected = PROJECTED.map((attr, i) => {
    names[`#p${i}`] = attr;
    return `#p${i}`;
  });
  const maxCalls = filtered ? FILTERED_MAX_CALLS : 1;
  const pageLimit = filtered ? FILTERED_PAGE_LIMIT : limit + 1;

  const matches: PlainItem[] = [];
  let nextKey: CursorKey | undefined;
  let calls = 0;
  while (matches.length < limit && calls < maxCalls) {
    calls += 1;
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: plan.index,
        KeyConditionExpression: 'PK = :pk AND #sort BETWEEN :lo AND :hi',
        ...(filter.expression === undefined ? {} : { FilterExpression: filter.expression }),
        ProjectionExpression: projected.join(', '),
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: {
          ':pk': partition,
          ':lo': plan.lower,
          ':hi': plan.upper,
          ...filter.values,
        },
        ScanIndexForward: false,
        Limit: pageLimit,
        ...(startKey === undefined ? {} : { ExclusiveStartKey: startKey }),
      }),
    );
    let cut = false;
    for (const item of out.Items ?? []) {
      if (matches.length === limit) {
        cut = true;
        break;
      }
      matches.push(item);
    }
    if (cut) {
      nextKey = keyOf(matches[matches.length - 1]!, plan);
      break;
    }
    startKey = out.LastEvaluatedKey;
    nextKey = startKey;
    if (startKey === undefined) break;
  }
  logger.debug('records.timeline', { petId, calls, count: matches.length, filtered });

  const nextCursor =
    nextKey === undefined ? undefined : await encodeCursor({ q: fingerprint, k: nextKey });
  return {
    items: matches.map((item) => toTimelineItem(item, lang)),
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}

/** `ExclusiveStartKey` of the LSI query that follows a returned match. */
const keyOf = (item: PlainItem, plan: Plan): CursorKey => ({
  PK: item.PK,
  SK: item.SK,
  [plan.sortAttribute]: item[plan.sortAttribute],
});
