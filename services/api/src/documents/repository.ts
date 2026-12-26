// Document repository (data-model 006-A to 006-T; T002 amendments) [FR-114] [FR-115] [FR-117] [FR-118] [FR-120] [NFR-034].
// Every DynamoDB access shared by the documents domain lives here: keys, `LSI1SK`, item builders (`DOC#`, `PDOC#`,
// link pairs), `isExpired` on every read, the `COUNTERS` update item, the processor steps 006-F and 006-H.
// Condition-failure items are read only through `platform/ddb-errors.ts`. No `Scan`. Every attribute name of every
// expression goes through `ExpressionAttributeNames`. Logs: ids and counts, never titles, notes or keys (CL-21).
import { BatchGetCommand, GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { DocType } from '@truffe-pet-health/shared/documents/doc-types';
import {
  DOCUMENT_MAX_PAGES,
  DOCUMENT_TIMING,
  PROCESSING_TAKEOVER_AFTER_MS,
} from '@truffe-pet-health/shared/documents/limits';
import {
  deriveDocumentState,
  type DocumentReason,
  type DocumentStatus,
  type DocumentStoredReason,
} from '@truffe-pet-health/shared/documents/reasons';
import {
  MAIN_INDEX,
  documentS3Keys,
  documentSortDate,
  isExpired,
  keys,
  lsi1,
  type PrimaryKey,
} from '@truffe-pet-health/shared/model/keys';
import { conditionFailedItem, type PlainItem } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import {
  NotFoundError,
  ResourceReadOnlyError,
  ServiceUnavailableError,
} from '../platform/errors.ts';
import { isConditionFailed, type transact } from '../pets/common.ts';

/** A stored `Document` item (unmarshalled). */
export type DocumentItem = PlainItem;
type TransactItem = NonNullable<Parameters<typeof transact>[0]>[number];

export const COUNTERS_ENTITY_TYPE = 'UserCounters';
const MAX_QUERY_PAGES = 5;
const BATCH_GET_MAX = 100;

export const withoutUndefined = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

/** `LSI1SK` of a `Document` (`DOC#<sortDate>#<docId>`). */
export const documentLsi1 = (sortDate: string, docId: string): string =>
  lsi1.documentByDate(sortDate, docId).LSI1SK;

/**
 * Every S3 key of one document, staging included. `pages` is the stored page count; a document that never became
 * available has none, so `DOCUMENT_MAX_PAGES` renditions are listed (T002 §2.1).
 */
export function allDocumentKeys(sub: string, docId: string, pages?: number): string[] {
  const count =
    typeof pages === 'number' && Number.isInteger(pages) && pages >= 1
      ? Math.min(pages, DOCUMENT_MAX_PAGES)
      : DOCUMENT_MAX_PAGES;
  return [
    documentS3Keys.staging(sub, docId),
    documentS3Keys.original(sub, docId),
    documentS3Keys.thumb(sub, docId),
    ...Array.from({ length: count }, (_, i) => documentS3Keys.page(sub, docId, i + 1)),
  ];
}

export const documentIdOf = (item: PlainItem): string => String(item.SK).replace(/^DOC#/, '');

/** Pet ids of a stored document (always an array of strings). */
export const petIdsOf = (item: PlainItem): string[] =>
  Array.isArray(item.petIds) ? item.petIds.filter((p): p is string => typeof p === 'string') : [];

const num = (v: unknown, fallback = 0): number => (typeof v === 'number' ? v : fallback);

export const linkCountOf = (item: PlainItem): number => num(item.linkCount);

// ---------------------------------------------------------------------------
// Errors shared by the services
// ---------------------------------------------------------------------------

/** 409 `RESOURCE_READ_ONLY` of a document that is not `available` (`deleting` has its own reason). */
export const documentNotAvailable = (status: unknown): ResourceReadOnlyError =>
  new ResourceReadOnlyError({
    details: { reason: status === 'deleting' ? 'document_deleting' : 'document_not_available' },
  });

// ---------------------------------------------------------------------------
// Derived state
// ---------------------------------------------------------------------------

/** Displayed status and reason: a `processing` item older than 15 minutes reads `rejected: processing_failed`. */
export function displayState(
  item: PlainItem,
  nowMs: number,
): { status: DocumentStatus; reason?: DocumentReason } {
  const startedAt =
    typeof item.processingStartedAt === 'string' ? Date.parse(item.processingStartedAt) : NaN;
  return deriveDocumentState(
    {
      status: item.status as DocumentStatus,
      ...(typeof item.reason === 'string' && { reason: item.reason as DocumentReason }),
      ...(Number.isNaN(startedAt) ? {} : { processingStartedAtMs: startedAt }),
    },
    nowMs,
  );
}

/** True when a `processing` item is shown `processing_failed` (the only `processing` state a user may delete). */
export const isProcessingFailed = (item: PlainItem, nowMs: number): boolean =>
  displayState(item, nowMs).reason === 'processing_failed';

// ---------------------------------------------------------------------------
// Item builders
// ---------------------------------------------------------------------------

export interface PendingDocumentInput {
  sub: string;
  docId: string;
  title: string;
  docType: DocType;
  docDate?: string | undefined;
  petIds: readonly string[];
  notes?: string | undefined;
  declaredMime: string;
  declaredSize: number;
  /** Owner's local date at creation (`PROFILE.timeZone`), never changed. */
  createdLocalDate: string;
  now: Date;
}

/** The `pending_upload` item written by 006-A (version 1, TTL 1 day). */
export function buildPendingDocument(input: PendingDocumentInput): DocumentItem {
  const sortDate = documentSortDate(input.docDate, input.createdLocalDate);
  const nowIso = input.now.toISOString();
  return withoutUndefined({
    ...keys.document(input.sub, input.docId),
    LSI1SK: documentLsi1(sortDate, input.docId),
    entityType: 'Document',
    ownerId: input.sub,
    docId: input.docId,
    title: input.title,
    docType: input.docType,
    docDate: input.docDate,
    sortDate,
    createdLocalDate: input.createdLocalDate,
    petIds: [...input.petIds],
    notes: input.notes,
    status: 'pending_upload',
    declaredMime: input.declaredMime,
    declaredSize: input.declaredSize,
    linkCount: 0,
    expiresAt: Math.floor(input.now.getTime() / 1000) + DOCUMENT_TIMING.pendingTtlSeconds,
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  });
}

/** `PetDocumentLink` of a document and a pet (denormalised list fields, `LSI1SK` for the pet list, T002 F-03). */
export function buildPetDocumentLinkItem(doc: PlainItem, petId: string): PlainItem {
  const docId = documentIdOf(doc);
  const sortDate = String(doc.sortDate);
  return withoutUndefined({
    ...keys.petDocumentLink(petId, docId),
    LSI1SK: lsi1.petDocumentByDate(sortDate, docId).LSI1SK,
    entityType: 'PetDocumentLink',
    ownerId: doc.ownerId,
    docId,
    title: doc.title,
    docType: doc.docType,
    docDate: doc.docDate,
    sortDate,
    mime: doc.mime,
    pages: doc.pages,
    thumbKey: doc.thumbKey,
  });
}

/** Both items of a record-document link (written and deleted in pairs). */
export function buildLinkItems(input: {
  sub: string;
  petId: string;
  recordId: string;
  docId: string;
  linkedAt: string;
}): [PlainItem, PlainItem] {
  const [recToDoc, docToRec] = keys.recordDocumentLinks(input.petId, input.recordId, input.docId);
  const body = {
    entityType: 'RecordDocumentLink',
    ownerId: input.sub,
    recordId: input.recordId,
    docId: input.docId,
    linkedAt: input.linkedAt,
  };
  return [
    { ...recToDoc, ...body },
    { ...docToRec, ...body },
  ];
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ReadOptions {
  /** Defaults to true (strongly consistent). */
  consistent?: boolean;
  now?: Date;
}

/** The document of `sub`, or undefined when missing, of another owner or expired (`isExpired`, T002). */
export async function getDocumentItem(
  sub: string,
  docId: string,
  options: ReadOptions = {},
): Promise<DocumentItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.document(sub, docId),
      ConsistentRead: options.consistent ?? true,
    }),
  );
  const item = out.Item;
  if (item?.ownerId !== sub || item.entityType !== 'Document') return undefined;
  return isExpired(
    typeof item.expiresAt === 'number' ? item.expiresAt : undefined,
    options.now ?? new Date(),
  )
    ? undefined
    : item;
}

/** Same as `getDocumentItem`; a missing, foreign or expired document is `NotFoundError` (CL-01). */
export async function getOwnedDocument(
  sub: string,
  docId: string,
  options: ReadOptions = {},
): Promise<DocumentItem> {
  const item = await getDocumentItem(sub, docId, options);
  if (item === undefined) throw new NotFoundError();
  return item;
}

/** `BatchGetItem` of `DOC#` items of `sub`, in the order of `docIds`; missing and expired ids are omitted. */
export async function batchGetDocuments(
  sub: string,
  docIds: readonly string[],
  options: ReadOptions & {
    projection?: { expression: string; names: Record<string, string> };
  } = {},
): Promise<DocumentItem[]> {
  const unique = [...new Set(docIds)];
  const found = new Map<string, DocumentItem>();
  const now = options.now ?? new Date();
  for (let i = 0; i < unique.length; i += BATCH_GET_MAX) {
    let pending: PrimaryKey[] = unique
      .slice(i, i + BATCH_GET_MAX)
      .map((docId) => keys.document(sub, docId));
    for (let attempt = 0; pending.length > 0; attempt += 1) {
      if (attempt >= 3) throw new ServiceUnavailableError();
      const table = mainTableName();
      const out = await getDocClient().send(
        new BatchGetCommand({
          RequestItems: {
            [table]: {
              Keys: pending,
              ConsistentRead: options.consistent ?? false,
              ...(options.projection !== undefined && {
                ProjectionExpression: options.projection.expression,
                ExpressionAttributeNames: options.projection.names,
              }),
            },
          },
        }),
      );
      for (const item of out.Responses?.[table] ?? []) {
        if (item.ownerId !== sub && options.projection === undefined) continue;
        if (isExpired(typeof item.expiresAt === 'number' ? item.expiresAt : undefined, now))
          continue;
        found.set(String(item.SK).replace(/^DOC#/, ''), item);
      }
      pending = (out.UnprocessedKeys?.[table]?.Keys as PrimaryKey[] | undefined) ?? [];
    }
  }
  return docIds.flatMap((id) => {
    const item = found.get(id);
    return item === undefined ? [] : [item];
  });
}

export type LsiKey = Record<string, unknown>;

export interface LsiPageQuery {
  /** `USER#<sub>` (vault, prefix `DOC#`) or `PET#<petId>` (pet list, prefix `PDOC#`). */
  partition: string;
  prefix: 'DOC#' | 'PDOC#';
  types?: readonly DocType[] | undefined;
  limit: number;
  startKey?: LsiKey | undefined;
  /** Drops an item before it is counted (expired documents). */
  keep?: (item: PlainItem) => boolean;
  /** Maximum calls when a filter leaves a page short (data-model 006-B: 2). */
  maxCalls?: number;
}

export interface LsiPage {
  items: PlainItem[];
  /** `ExclusiveStartKey` of the next page (the key of the last returned item when the page was cut), if any. */
  lastKey?: LsiKey | undefined;
}

const lsiKeyOf = (item: PlainItem): LsiKey => ({ PK: item.PK, SK: item.SK, LSI1SK: item.LSI1SK });

/** `Query LSI1`, newest sort date first, with the optional `docType` filter and at most `maxCalls` calls (006-B, 006-C). */
export async function queryLsi1Page(q: LsiPageQuery): Promise<LsiPage> {
  const maxCalls = q.maxCalls ?? 2;
  const filtered = q.types !== undefined && q.types.length > 0;
  const names: Record<string, string> = { '#pk': 'PK', '#lsi': 'LSI1SK' };
  const values: Record<string, unknown> = { ':pk': q.partition, ':prefix': q.prefix };
  if (filtered) {
    names['#docType'] = 'docType';
    q.types!.forEach((t, i) => {
      values[`:t${i}`] = t;
    });
  }
  const items: PlainItem[] = [];
  let startKey = q.startKey;
  let lastKey: LsiKey | undefined;
  for (let call = 0; call < maxCalls; call += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        IndexName: MAIN_INDEX.LSI1,
        KeyConditionExpression: '#pk = :pk AND begins_with(#lsi, :prefix)',
        ...(filtered && {
          FilterExpression: `#docType IN (${q.types!.map((_, i) => `:t${i}`).join(', ')})`,
        }),
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ScanIndexForward: false,
        Limit: q.limit,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    for (const item of out.Items ?? []) {
      if (q.keep === undefined || q.keep(item)) items.push(item);
    }
    lastKey = out.LastEvaluatedKey;
    startKey = lastKey;
    if (items.length >= q.limit || lastKey === undefined) break;
  }
  if (items.length > q.limit) {
    items.length = q.limit;
    lastKey = lsiKeyOf(items[q.limit - 1]!);
  }
  return { items, lastKey };
}

/** `COUNTERS.storageBytesUsed` of `sub` (0 when absent). */
export async function readStorageUsedBytes(sub: string, consistent = false): Promise<number> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.userCounters(sub),
      ProjectionExpression: '#used',
      ExpressionAttributeNames: { '#used': 'storageBytesUsed' },
      ConsistentRead: consistent,
    }),
  );
  return num((out.Item as { storageBytesUsed?: unknown } | undefined)?.storageBytesUsed);
}

export interface LinkRow {
  petId: string;
  recordId: string;
  docId: string;
}

/** Queries the link items of a pet partition under `LINK#REC#<recordId>#` or `LINK#DOC#<docId>#` (strongly consistent, <= 20). */
async function queryLinkItems(petId: string, prefix: string): Promise<PlainItem[]> {
  const rows: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
        ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
        ExpressionAttributeValues: { ':pk': keys.pet(petId).PK, ':prefix': prefix },
        ConsistentRead: true,
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    rows.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return rows;
  }
  throw new ServiceUnavailableError();
}

/** Links of one record: `{ docId, linkedAt }` from `LINK#REC#<recordId>#DOC#<docId>`. */
export async function queryRecordLinks(
  petId: string,
  recordId: string,
): Promise<{ docId: string; linkedAt?: string }[]> {
  const rows = await queryLinkItems(petId, `LINK#REC#${recordId}#DOC#`);
  return rows.map((r) => ({
    docId: String(r.SK).split('#DOC#')[1] ?? '',
    ...(typeof r.linkedAt === 'string' && { linkedAt: r.linkedAt }),
  }));
}

/** Links of one document on one pet: record ids from `LINK#DOC#<docId>#REC#<recordId>`. */
export async function queryDocumentLinks(petId: string, docId: string): Promise<LinkRow[]> {
  const rows = await queryLinkItems(petId, `LINK#DOC#${docId}#REC#`);
  return rows.map((r) => ({ petId, docId, recordId: String(r.SK).split('#REC#')[1] ?? '' }));
}

// ---------------------------------------------------------------------------
// Counters (006-G, 006-N step 4, 006-S)
// ---------------------------------------------------------------------------

/**
 * `Update COUNTERS` item: `ADD storageBytesUsed :bytes, documents :docs` with `entityType = if_not_exists` (the item may
 * not exist yet, 003 rule). `maxBefore` adds the quota condition of the commit
 * (`attribute_not_exists(used) OR used <= :maxBefore`, with `maxBefore = quota - size`).
 */
export function countersUpdateItem(input: {
  sub: string;
  bytes: number;
  documents: number;
  maxBefore?: number;
}): TransactItem {
  return {
    Update: {
      TableName: mainTableName(),
      Key: keys.userCounters(input.sub),
      UpdateExpression: 'SET #et = if_not_exists(#et, :et) ADD #used :bytes, #docs :docs',
      ExpressionAttributeNames: {
        '#et': 'entityType',
        '#used': 'storageBytesUsed',
        '#docs': 'documents',
      },
      ExpressionAttributeValues: {
        ':et': COUNTERS_ENTITY_TYPE,
        ':bytes': input.bytes,
        ':docs': input.documents,
        ...(input.maxBefore !== undefined && { ':maxBefore': input.maxBefore }),
      },
      ...(input.maxBefore !== undefined && {
        ConditionExpression: 'attribute_not_exists(#used) OR #used <= :maxBefore',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
      }),
    },
  };
}

// ---------------------------------------------------------------------------
// Processor steps (006-F start, 006-H reject); the commit 006-G is built by the processor from the helpers above
// ---------------------------------------------------------------------------

export type StartProcessingResult =
  | { outcome: 'started'; item: DocumentItem }
  | { outcome: 'not_started'; current: DocumentItem | undefined };

/**
 * 006-F: `pending_upload -> processing`, or a takeover of a `processing` item older than the takeover delay (150 s)
 * (`ReturnValuesOnConditionCheckFailure: ALL_OLD`: a fresh `processing`, `available` or `rejected` item comes back as `current`).
 */
export async function startProcessing(
  sub: string,
  docId: string,
  now: Date,
): Promise<StartProcessingResult> {
  const nowIso = now.toISOString();
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.document(sub, docId),
        UpdateExpression:
          'SET #status = :processing, #started = :now, #updatedAt = :now ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND #ownerId = :sub AND (#status = :pending OR (#status = :processing AND #started < :stale))',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#started': 'processingStartedAt',
          '#updatedAt': 'updatedAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
        },
        ExpressionAttributeValues: {
          ':sub': sub,
          ':processing': 'processing',
          ':pending': 'pending_upload',
          ':now': nowIso,
          ':stale': new Date(now.getTime() - PROCESSING_TAKEOVER_AFTER_MS).toISOString(),
          ':one': 1,
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'started', item: out.Attributes as DocumentItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return { outcome: 'not_started', current: conditionFailedItem(err) };
  }
}

export type RejectResult =
  | { outcome: 'rejected'; item: DocumentItem }
  | { outcome: 'not_rejected'; current: DocumentItem | undefined };

/**
 * 006-H: `processing -> rejected` with `reason`, `rejectedAt` and the 7-day TTL (T002: `rejectedAt` feeds the notification id).
 * `attemptStartedAt` fences the write on the attempt (`processingStartedAt = :mine`): a stale attempt that was taken over
 * can never reject its successor's document.
 */
export async function rejectDocument(
  sub: string,
  docId: string,
  reason: DocumentStoredReason,
  now: Date,
  attemptStartedAt?: string,
): Promise<RejectResult> {
  const nowIso = now.toISOString();
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.document(sub, docId),
        UpdateExpression:
          'SET #status = :rejected, #reason = :reason, #rejectedAt = :now, #updatedAt = :now, #expiresAt = :expires ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND #ownerId = :sub AND #status = :processing' +
          (attemptStartedAt === undefined ? '' : ' AND #started = :mine'),
        ExpressionAttributeNames: {
          ...(attemptStartedAt === undefined ? {} : { '#started': 'processingStartedAt' }),
          '#status': 'status',
          '#reason': 'reason',
          '#rejectedAt': 'rejectedAt',
          '#updatedAt': 'updatedAt',
          '#expiresAt': 'expiresAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
        },
        ExpressionAttributeValues: {
          ':sub': sub,
          ':rejected': 'rejected',
          ':processing': 'processing',
          ':reason': reason,
          ...(attemptStartedAt === undefined ? {} : { ':mine': attemptStartedAt }),
          ':now': nowIso,
          ':expires': Math.floor(now.getTime() / 1000) + DOCUMENT_TIMING.rejectedTtlSeconds,
          ':one': 1,
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'rejected', item: out.Attributes as DocumentItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return { outcome: 'not_rejected', current: conditionFailedItem(err) };
  }
}
