// Feedback repository (data-model 008 v1.1 sections 2.5, 3 and 4) [FR-211] [FR-212] [NFR-020] [NFR-034]. Every DynamoDB
// access of `USER#<sub>/FEEDBACK#<feedbackId>` and of the inbox index lives here: conditional create with replay, detail
// read, the GSI2 inbox query (keys only) + `BatchGetItem`, and the resolve transaction (Update + audit Put).
// No `Scan`. Every attribute name of every expression goes through `ExpressionAttributeNames`. Nothing here logs: texts,
// ids of imports and keys never leave (CL-17, NFR-021).
import {
  BatchGetCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { FEEDBACK_PERMISSION_MS } from '@truffe-pet-health/shared/feedback/limits';
import {
  ATTR,
  MAIN_INDEX,
  TTL_SECONDS,
  gsi2,
  isExpired,
  keys,
  ttlFrom,
  type FeedbackStatus,
} from '@truffe-pet-health/shared/model/keys';
import { isConditionFailed, transact } from '../pets/common.ts';
import type { AuditItem } from '../platform/audit.ts';
import {
  cancellationReasons,
  conditionFailedItem,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { auditTableName, getDocClient, mainTableName } from '../platform/ddb.ts';
import { ServiceUnavailableError } from '../platform/errors.ts';

export const FEEDBACK_ENTITY = 'Feedback';

/** The server-resolved reference stored on a report (ids only, CL-18, CL-19). */
export interface StoredImportRef {
  importId: string;
  proposalId: string;
  field: string;
  fileId: string;
  page: number;
  source: 'upload' | 'vault';
  docId?: string;
}

export interface FeedbackItemInput {
  sub: string;
  feedbackId: string;
  category: string;
  /** Sanitised text (1 to 2,000 code points). */
  text: string;
  screen?: string | undefined;
  importRef?: StoredImportRef | undefined;
  /** Only meaningful with `importRef`: the user ticked the page permission box. */
  allowPage?: boolean | undefined;
  requestHash: string;
  now: Date;
}

export const subOfItem = (item: PlainItem): string => String(item.PK).replace(/^USER#/, '');
export const feedbackIdOfItem = (item: PlainItem): string =>
  String(item.SK).replace(/^FEEDBACK#/, '');

/** The stored item of a new report (data-model 2.5): GSI2 keys with the category, `version` 1, `status` `open`. */
export function buildFeedbackItem(input: FeedbackItemInput): PlainItem {
  const createdAt = input.now.toISOString();
  const permission = input.importRef !== undefined && input.allowPage === true;
  return {
    ...keys.feedback(input.sub, input.feedbackId),
    ...gsi2.feedback('open', createdAt, input.category, input.sub, input.feedbackId),
    [ATTR.ENTITY_TYPE]: FEEDBACK_ENTITY,
    category: input.category,
    text: input.text,
    ...(input.screen !== undefined && { context: { screen: input.screen } }),
    ...(input.importRef !== undefined && { importRef: { ...input.importRef } }),
    ...(permission && {
      pagePermissionUntil: new Date(input.now.getTime() + FEEDBACK_PERMISSION_MS).toISOString(),
    }),
    status: 'open',
    [ATTR.CREATED_AT]: createdAt,
    requestHash: input.requestHash,
    [ATTR.VERSION]: 1,
  };
}

const expired = (item: PlainItem, now: Date): boolean =>
  isExpired(typeof item.expiresAt === 'number' ? item.expiresAt : undefined, now);

/** The report, or undefined when absent or expired (TTL is lazy: expired items read as absent). */
export async function getFeedback(
  sub: string,
  feedbackId: string,
  options: { consistent?: boolean; now: Date },
): Promise<PlainItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.feedback(sub, feedbackId),
      ConsistentRead: options.consistent ?? true,
    }),
  );
  const item = out.Item;
  if (item?.entityType !== FEEDBACK_ENTITY || expired(item, options.now)) return undefined;
  return item;
}

export type PutFeedbackResult =
  { outcome: 'created' } | { outcome: 'exists'; item: PlainItem | undefined };

/** `PutItem` with `attribute_not_exists(PK)`; an existing item (same key) comes back with `ALL_OLD`. */
export async function putFeedback(item: PlainItem): Promise<PutFeedbackResult> {
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: item,
        ConditionExpression: 'attribute_not_exists(#pk)',
        ExpressionAttributeNames: { '#pk': 'PK' },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'created' };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return { outcome: 'exists', item: conditionFailedItem(err) };
  }
}

// ---------------------------------------------------------------------------
// Inbox (AP-42): GSI2 keys, then one BatchGetItem
// ---------------------------------------------------------------------------

/** One GSI2 entry (KEYS_ONLY: the index and table keys). */
export interface IndexKey {
  PK: string;
  SK: string;
  GSI2PK: string;
  GSI2SK: string;
}

export interface IndexPage {
  keys: IndexKey[];
  /** `LastEvaluatedKey` of the call; undefined at the end of the partition. */
  lastKey: Record<string, unknown> | undefined;
}

const indexKeyOf = (row: Record<string, unknown>): IndexKey => ({
  PK: String(row.PK),
  SK: String(row.SK),
  GSI2PK: String(row.GSI2PK),
  GSI2SK: String(row.GSI2SK),
});

/** Category segment of a `GSI2SK` (`<createdAt>#<category>#<sub>#<feedbackId>`). */
export const categoryOfIndexKey = (key: IndexKey): string => key.GSI2SK.split('#')[1] ?? '';

/** `Query GSI2 GSI2PK = FEEDBACK#<status>`, newest first (eventually consistent: a GSI cannot be read consistently). */
export async function queryFeedbackIndex(input: {
  status: FeedbackStatus;
  limit: number;
  startKey?: Record<string, unknown> | undefined;
}): Promise<IndexPage> {
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.GSI2,
      KeyConditionExpression: '#gsi2pk = :pk',
      ExpressionAttributeNames: { '#gsi2pk': 'GSI2PK' },
      ExpressionAttributeValues: { ':pk': `FEEDBACK#${input.status}` },
      ScanIndexForward: false,
      Limit: input.limit,
      ...(input.startKey !== undefined && { ExclusiveStartKey: input.startKey }),
    }),
  );
  return { keys: (out.Items ?? []).map(indexKeyOf), lastKey: out.LastEvaluatedKey };
}

const BATCH_GET_TRIES = 4;

/** One `BatchGetItem` of the base items (≤ 100 keys), `UnprocessedKeys` retried; absent items are omitted. */
export async function batchGetFeedback(
  indexKeys: readonly IndexKey[],
): Promise<Map<string, PlainItem>> {
  const found = new Map<string, PlainItem>();
  if (indexKeys.length === 0) return found;
  const table = mainTableName();
  let pending: { PK: string; SK: string }[] = indexKeys.map((k) => ({ PK: k.PK, SK: k.SK }));
  for (let attempt = 0; pending.length > 0; attempt += 1) {
    if (attempt >= BATCH_GET_TRIES) throw new ServiceUnavailableError();
    const out = await getDocClient().send(
      new BatchGetCommand({ RequestItems: { [table]: { Keys: pending } } }),
    );
    for (const item of out.Responses?.[table] ?? []) found.set(`${item.PK}|${item.SK}`, item);
    pending = (out.UnprocessedKeys?.[table]?.Keys ?? []) as { PK: string; SK: string }[];
  }
  return found;
}

// ---------------------------------------------------------------------------
// Resolve (2 items, 2 tables)
// ---------------------------------------------------------------------------

export interface ResolveInput {
  sub: string;
  feedbackId: string;
  expectedVersion: number;
  staffSub: string;
  now: Date;
  /** Built once by the caller with `buildAuditItem` (identical on every retry of the transaction). */
  auditItem: AuditItem;
}

export type ResolveResult =
  | { outcome: 'resolved'; fields: PlainItem }
  | { outcome: 'absent' }
  | { outcome: 'already_resolved'; item: PlainItem }
  | { outcome: 'version_conflict'; item: PlainItem };

/**
 * `TransactWriteItems` [Update `FEEDBACK#`, Put audit]. The Update needs `#version = :v AND #status = :open` and asks for
 * `ALL_OLD` on a failed condition: absent -> `absent`; `resolved` -> `already_resolved` (the audit item was never written by
 * this transaction); `open` with another version -> `version_conflict`. Any other cancellation (audit item, throttling) is a
 * 503, never an audit-less success.
 */
export async function resolveFeedbackItem(input: ResolveInput): Promise<ResolveResult> {
  const resolvedAt = input.now.toISOString();
  const expiresAt = ttlFrom(input.now, TTL_SECONDS.feedbackAfterResolution);
  const items: NonNullable<TransactWriteCommandInput['TransactItems']> = [
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.feedback(input.sub, input.feedbackId),
        UpdateExpression:
          'SET #status = :resolved, #resolvedAt = :now, #resolvedBy = :by, #gsi2pk = :gsi2pk, #expiresAt = :exp ' +
          'REMOVE #permission ADD #version :one',
        ConditionExpression: '#version = :v AND #status = :open',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#resolvedAt': 'resolvedAt',
          '#resolvedBy': 'resolvedBy',
          '#gsi2pk': 'GSI2PK',
          '#expiresAt': ATTR.TTL,
          '#permission': 'pagePermissionUntil',
          '#version': ATTR.VERSION,
        },
        ExpressionAttributeValues: {
          ':resolved': 'resolved',
          ':open': 'open',
          ':now': resolvedAt,
          ':by': input.staffSub,
          ':gsi2pk': 'FEEDBACK#resolved',
          ':exp': expiresAt,
          ':one': 1,
          ':v': input.expectedVersion,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    {
      Put: {
        TableName: auditTableName(),
        Item: input.auditItem,
        ConditionExpression: 'attribute_not_exists(#pk)',
        ExpressionAttributeNames: { '#pk': 'PK' },
      },
    },
  ];
  try {
    await transact(items);
  } catch (err) {
    const reasons = cancellationReasons(err);
    const first = reasons[0];
    if (first?.code !== 'ConditionalCheckFailed') {
      if (reasons.length > 0) throw new ServiceUnavailableError({ cause: err });
      throw err;
    }
    if (first.item === undefined) return { outcome: 'absent' };
    if (first.item.status === 'resolved') return { outcome: 'already_resolved', item: first.item };
    return { outcome: 'version_conflict', item: first.item };
  }
  return {
    outcome: 'resolved',
    fields: {
      resolvedAt,
      resolvedBy: input.staffSub,
      expiresAt,
      version: input.expectedVersion + 1,
    },
  };
}
