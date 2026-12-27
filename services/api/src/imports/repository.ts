// Imports repository (data-model 007 v1.1 sections 2 to 4.1, T002 amendments) [FR-123] [FR-126] [FR-133] [FR-134] [FR-145]
// [NFR-010] [NFR-034]. Every DynamoDB access of the `IMPORT#<importId>` partition lives here: META, FILE#, PAGE#, PROP#,
// RPROP#, the QUOTA and AISPEND writers (through `quota.ts`), `isExpired` on every read, transactions with the item
// counts of section 4.1 (create <= 11, submit <= 12, confirmed <= 11), the sequential BatchWrite with its UnprocessedItems
// budget, the resumable discard and the per-proposal confirm claim. The trigger is `trigger.ts`.
// Condition-failure items are read only through `platform/ddb-errors.ts`. No `Scan`. Every attribute name of every
// expression goes through `ExpressionAttributeNames`. Nothing here logs: extracted values, labels and keys never leave.
// `META.version` is bumped only by client-visible changes (submit, PATCH, discard, retry, confirm transitions, finalise);
// preparation, trigger, claim, lease, progress, confirmProgress and originalsJob never bump it (section 2).
import { createHash } from 'node:crypto';
import { ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import {
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  IMPORT_LIMITS,
  IMPORT_NO_DISCARD_STATUSES,
  type ImportFailReason,
  type ImportStatus,
} from '@truffe-pet-health/shared/imports/limits';
import {
  MAIN_INDEX,
  gsi1,
  isExpired,
  keys,
  s3Keys,
  ttl,
} from '@truffe-pet-health/shared/model/keys';
import {
  cancellationReasons,
  conditionFailedItem,
  hasRetryableCancellation,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { NotFoundError, ServiceUnavailableError } from '../platform/errors.ts';
import { isConditionFailed, isTransactionCanceled, transact } from '../pets/common.ts';
import { deleteObjects, documentsBucket, documentsS3 } from '../documents/storage.ts';
import {
  commitQuotaItem,
  discardReleasesQuota,
  needsReservation,
  quotaExpiresAt,
  releaseQuotaItem,
  reserveQuotaItem,
  usageOf,
  type QuotaTransactItem,
  type QuotaUsage,
} from './quota.ts';

export type { PlainItem };
type TransactItem = QuotaTransactItem;

export const IMPORT_ENTITY = {
  import: 'Import',
  file: 'ImportFile',
  page: 'ImportPageResult',
  proposal: 'ExtractionProposal',
  reminderProposal: 'ReminderProposal',
  spend: 'AiSpend',
} as const;

/** Worker lease (D2): longer than the 15-minute Lambda timeout. */
export const WORKER_LEASE_MS = 16 * 60_000;
/** A `checking` file older than this may be taken over by another preparation (006 D25 rule). */
export const FILE_CHECKING_TAKEOVER_MS = 150_000;
/** `PAGE#` guard: a larger marshalled item fails the page `ai_invalid_output` (section 2.3). */
export const PAGE_RESULT_HARD_LIMIT_BYTES = 64 * 1024;
export const MAX_PROPOSALS_PER_IMPORT = 200;
/** `BatchWriteItem` budget (section 4.1 step 8). */
export const BATCH_WRITE_MAX_TRIES = 8;
const BATCH_SIZE = 25;
const MAX_QUERY_PAGES = 20;
const MAX_CONFIRM_FILES = 10;

const epoch = (d: Date): number => Math.floor(d.getTime() / 1000);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const ATTRIBUTE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const PROTECTED_ATTRIBUTES: ReadonlySet<string> = new Set([
  'PK',
  'SK',
  'GSI1PK',
  'GSI1SK',
  'entityType',
  'version',
  'ownerId',
  'expiresAt',
  'confirmState',
]);

interface SetClause {
  parts: string[];
  names: Record<string, string>;
  values: Record<string, unknown>;
}

/** `#<prefix>0 = :<prefix>0, ...` for the given attributes (names always aliased, undefined values skipped). */
function setClause(
  attrs: Record<string, unknown>,
  prefix: string,
  allowed?: ReadonlySet<string>,
): SetClause {
  const out: SetClause = { parts: [], names: {}, values: {} };
  let i = 0;
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined) continue;
    if (!ATTRIBUTE_NAME.test(name) || PROTECTED_ATTRIBUTES.has(name)) {
      throw new TypeError(`attribute not writable: ${name}`);
    }
    if (allowed !== undefined && !allowed.has(name)) {
      throw new TypeError(`attribute not allowed: ${name}`);
    }
    out.names[`#${prefix}${i}`] = name;
    out.values[`:${prefix}${i}`] = value;
    out.parts.push(`#${prefix}${i} = :${prefix}${i}`);
    i += 1;
  }
  return out;
}

const removeClause = (
  attrs: readonly string[],
  prefix: string,
): { parts: string[]; names: Record<string, string> } => {
  const names: Record<string, string> = {};
  const parts = attrs.map((name, i) => {
    if (!ATTRIBUTE_NAME.test(name) || PROTECTED_ATTRIBUTES.has(name)) {
      throw new TypeError(`attribute not removable: ${name}`);
    }
    names[`#${prefix}${i}`] = name;
    return `#${prefix}${i}`;
  });
  return { parts, names };
};

const failedCondition = (reasons: ReturnType<typeof cancellationReasons>, index: number): boolean =>
  reasons[index]?.code === 'ConditionalCheckFailed';

/** Bytes DynamoDB charges for a value (attribute names and values), close enough for the 64 KB / 6 KB guards. */
export function dynamoItemSize(item: unknown): number {
  const utf8 = (s: string): number => Buffer.byteLength(s, 'utf8');
  const value = (x: unknown): number => {
    if (x === null || x === undefined || typeof x === 'boolean') return 1;
    if (typeof x === 'string') return utf8(x);
    if (typeof x === 'number') {
      const digits = String(Math.abs(x)).replace(/[.e+-]/gi, '').length;
      return Math.min(21, Math.ceil(digits / 2) + 1);
    }
    if (x instanceof Set) return [...x].reduce<number>((n, e) => n + value(e), 0);
    if (Array.isArray(x)) return 3 + x.reduce<number>((n, e) => n + 1 + value(e), 0);
    if (typeof x === 'object') return 3 + members(x as Record<string, unknown>, 1);
    return 0;
  };
  const members = (o: Record<string, unknown>, overhead: number): number =>
    Object.entries(o)
      .filter(([, v]) => v !== undefined)
      .reduce((n, [k, v]) => n + utf8(k) + overhead + value(v), 0);
  return members(item as Record<string, unknown>, 0);
}

/** SHA-256 (hex) of the canonical form (sorted keys) of the create body: the `requestHash` of data-model 2.1. */
export function canonicalRequestHash(body: unknown): string {
  const canon = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canon);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, x]) => [k, canon(x)]),
      );
    }
    return v;
  };
  return createHash('sha256')
    .update(JSON.stringify(canon(body)), 'utf8')
    .digest('hex');
}

export const fileIdOf = (file: PlainItem): string => String(file.SK).replace(/^FILE#/, '');
export const proposalIdOf = (item: PlainItem): string => String(item.SK).split('#').at(-1) ?? '';

/** `groups[].label` is never stored: it is derived at read (data-model 2.1). */
export function storableGroups(
  groups: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  return groups.map((g) => {
    const { label: _label, ...rest } = g;
    return rest;
  });
}

// ---------------------------------------------------------------------------
// Item builders
// ---------------------------------------------------------------------------

export interface ImportMetaInput {
  sub: string;
  importId: string;
  target: { kind: 'pet'; petId: string } | { kind: 'new_pet' };
  keepOriginals: boolean;
  fileCount: number;
  /** Upload files still to be prepared (vault files need no upload). */
  filesPending: number;
  requestHash: string;
  now: Date;
}

/** The draft `META` of create (version 1, TTL 1 day, GSI1 key for the list and the purge). */
export function buildImportMeta(input: ImportMetaInput): PlainItem {
  const nowIso = input.now.toISOString();
  return {
    ...keys.import(input.importId),
    ...gsi1.import(input.sub, nowIso, input.importId),
    entityType: IMPORT_ENTITY.import,
    ownerId: input.sub,
    target: input.target,
    status: 'draft',
    fileCount: input.fileCount,
    filesPending: input.filesPending,
    pageCount: 0,
    keepOriginals: input.keepOriginals,
    requestHash: input.requestHash,
    createdAt: nowIso,
    lastProgressAt: nowIso,
    expiresAt: epoch(input.now) + ttl.importDraft,
    version: 1,
  };
}

export interface ImportFileInput {
  importId: string;
  fileId: string;
  index: number;
  source: 'upload' | 'vault';
  docId?: string | undefined;
  label?: string | undefined;
  declaredMime?: string | undefined;
  declaredSize?: number | undefined;
  /** Vault sources arrive prepared (`queued`) with the page data of the 006 renditions. */
  pages?: number | undefined;
  pageSizes?: [number, number][] | undefined;
  now: Date;
}

/** A `FILE#` item: `uploading` for an upload, `queued` for a vault document. */
export function buildImportFile(input: ImportFileInput): PlainItem {
  const item: PlainItem = {
    ...keys.importFile(input.importId, input.fileId),
    entityType: IMPORT_ENTITY.file,
    index: input.index,
    source: input.source,
    docId: input.docId,
    label: input.label,
    declaredMime: input.declaredMime,
    declaredSize: input.declaredSize,
    pages: input.pages,
    pageSizes: input.pageSizes,
    status: input.source === 'upload' ? 'uploading' : 'queued',
    expiresAt: epoch(input.now) + ttl.importDraft,
  };
  return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined));
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface ReadOptions {
  /** Defaults to true (strongly consistent: ownership and status checks never read a stale deny, CL-01). */
  consistent?: boolean;
  now?: Date;
}

const expired = (item: PlainItem, now: Date): boolean =>
  isExpired(typeof item.expiresAt === 'number' ? item.expiresAt : undefined, now);

/** The import's `META` of `sub`, or undefined when missing, of another owner or expired. */
export async function getImportMeta(
  sub: string,
  importId: string,
  options: ReadOptions = {},
): Promise<PlainItem | undefined> {
  const item = await getImportMetaAny(importId, options);
  if (item?.ownerId !== sub) return undefined;
  return item;
}

/** `META` of an import without an owner check (worker and processor, which hold the id from a trusted event). */
export async function getImportMetaAny(
  importId: string,
  options: ReadOptions = {},
): Promise<PlainItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.import(importId),
      ConsistentRead: options.consistent ?? true,
    }),
  );
  const item = out.Item;
  if (item?.entityType !== IMPORT_ENTITY.import) return undefined;
  return expired(item, options.now ?? new Date()) ? undefined : item;
}

/** Same as `getImportMeta`; a missing, foreign or expired import is `NotFoundError` (CL-01). */
export async function getOwnedImport(
  sub: string,
  importId: string,
  options: ReadOptions = {},
): Promise<PlainItem> {
  const item = await getImportMeta(sub, importId, options);
  if (item === undefined) throw new NotFoundError();
  return item;
}

interface PartitionQuery {
  importId: string;
  /** `begins_with(SK, prefix)` or `SK BETWEEN from AND to`; none = the whole partition. */
  prefix?: string;
  between?: [string, string];
  consistent?: boolean;
  projection?: { expression: string; names: Record<string, string> };
}

/** Query of one import partition, looping on `LastEvaluatedKey` (bounded). */
async function queryPartition(q: PartitionQuery): Promise<PlainItem[]> {
  const names: Record<string, string> = { '#pk': 'PK', ...q.projection?.names };
  const values: Record<string, unknown> = { ':pk': keys.import(q.importId).PK };
  let key = '#pk = :pk';
  if (q.prefix !== undefined || q.between !== undefined) {
    names['#sk'] = 'SK';
    if (q.prefix !== undefined) {
      key += ' AND begins_with(#sk, :prefix)';
      values[':prefix'] = q.prefix;
    } else if (q.between !== undefined) {
      key += ' AND #sk BETWEEN :from AND :to';
      values[':from'] = q.between[0];
      values[':to'] = q.between[1];
    }
  }
  const items: PlainItem[] = [];
  let startKey: Record<string, unknown> | undefined;
  for (let page = 0; page < MAX_QUERY_PAGES; page += 1) {
    const out = await getDocClient().send(
      new QueryCommand({
        TableName: mainTableName(),
        KeyConditionExpression: key,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ConsistentRead: q.consistent ?? true,
        ...(q.projection !== undefined && { ProjectionExpression: q.projection.expression }),
        ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
      }),
    );
    items.push(...(out.Items ?? []));
    startKey = out.LastEvaluatedKey;
    if (startKey === undefined) return items;
  }
  throw new ServiceUnavailableError();
}

export interface ImportDetail {
  meta: PlainItem;
  files: PlainItem[];
}

/** 007-C: `META` and `FILE#` items in one consistent query (`FILE# < META` byte-wise). Undefined when absent/foreign/expired. */
export async function getImportDetail(
  sub: string,
  importId: string,
  options: ReadOptions = {},
): Promise<ImportDetail | undefined> {
  const now = options.now ?? new Date();
  const items = await queryPartition({
    importId,
    between: ['FILE#', 'META'],
    consistent: options.consistent ?? true,
  });
  const meta = items.find((i) => i.SK === 'META');
  if (meta?.ownerId !== sub || expired(meta, now)) return undefined;
  return { meta, files: items.filter((i) => i.SK !== 'META') };
}

/** 007-D: every `PROP#` of the import (loops on `LastEvaluatedKey`). Expired items are dropped. */
export async function queryProposals(
  importId: string,
  options: ReadOptions = {},
): Promise<PlainItem[]> {
  const now = options.now ?? new Date();
  const items = await queryPartition({
    importId,
    prefix: 'PROP#',
    consistent: options.consistent ?? true,
  });
  return items.filter((i) => !expired(i, now));
}

/** 007-M: every `RPROP#` of the import. */
export async function queryReminderProposals(
  importId: string,
  options: ReadOptions = {},
): Promise<PlainItem[]> {
  const now = options.now ?? new Date();
  const items = await queryPartition({
    importId,
    prefix: 'RPROP#',
    consistent: options.consistent ?? true,
  });
  return items.filter((i) => !expired(i, now));
}

/** 007-E: the `PAGE#` checkpoints (read once per worker run). */
export async function queryPageResults(
  importId: string,
  options: ReadOptions = {},
): Promise<PlainItem[]> {
  return queryPartition({ importId, prefix: 'PAGE#', consistent: options.consistent ?? true });
}

/** 007-W: one `FILE#` (consistent, expired items are absent). */
export async function getImportFile(
  importId: string,
  fileId: string,
  options: ReadOptions = {},
): Promise<PlainItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.importFile(importId, fileId),
      ConsistentRead: options.consistent ?? true,
    }),
  );
  const item = out.Item;
  if (item === undefined || expired(item, options.now ?? new Date())) return undefined;
  return item;
}

/** One `PROP#` by its sort key (consistent). */
export async function getProposal(
  importId: string,
  sk: string,
  options: ReadOptions = {},
): Promise<PlainItem | undefined> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: { PK: keys.import(importId).PK, SK: sk },
      ConsistentRead: options.consistent ?? true,
    }),
  );
  const item = out.Item;
  if (item === undefined || expired(item, options.now ?? new Date())) return undefined;
  return item;
}

export interface ImportListPage {
  items: PlainItem[];
  lastKey?: Record<string, unknown> | undefined;
}

/** 007-A / 007-B: the owner's imports, newest first (GSI1 `IMPORT#`), expired items hidden. */
export async function listImports(
  sub: string,
  options: { limit: number; startKey?: Record<string, unknown> | undefined; now?: Date },
): Promise<ImportListPage> {
  const now = options.now ?? new Date();
  const out = await getDocClient().send(
    new QueryCommand({
      TableName: mainTableName(),
      IndexName: MAIN_INDEX.GSI1,
      KeyConditionExpression: '#pk = :pk AND begins_with(#sk, :prefix)',
      ExpressionAttributeNames: { '#pk': 'GSI1PK', '#sk': 'GSI1SK' },
      ExpressionAttributeValues: { ':pk': `USER#${sub}`, ':prefix': 'IMPORT#' },
      ScanIndexForward: false,
      Limit: options.limit,
      ...(options.startKey !== undefined && { ExclusiveStartKey: options.startKey }),
    }),
  );
  return {
    items: (out.Items ?? []).filter((i) => !expired(i, now)),
    lastKey: out.LastEvaluatedKey,
  };
}

/** The staging object of every upload `FILE#` still `uploading`, listed in one `ListObjectsV2` (007-P). */
export async function findMissingUploads(
  sub: string,
  importId: string,
  files: readonly PlainItem[],
  s3: Pick<S3Client, 'send'> = documentsS3(),
): Promise<string[]> {
  const uploading = files.filter((f) => f.source === 'upload' && f.status === 'uploading');
  if (uploading.length === 0) return [];
  const prefix = `uploads/${sub}/imports/${importId}/`;
  const present = new Set<string>();
  let token: string | undefined;
  for (let page = 0; page < 3; page += 1) {
    const out = await s3.send(
      new ListObjectsV2Command({
        Bucket: documentsBucket(),
        Prefix: prefix,
        MaxKeys: 100,
        ...(token !== undefined && { ContinuationToken: token }),
      }),
    );
    for (const o of out.Contents ?? []) if (o.Key !== undefined) present.add(o.Key);
    token = out.IsTruncated === true ? out.NextContinuationToken : undefined;
    if (token === undefined) break;
  }
  return uploading
    .map(fileIdOf)
    .filter((fileId) => !present.has(s3Keys.importStaging(sub, importId, fileId)));
}

// ---------------------------------------------------------------------------
// Create (step 1)
// ---------------------------------------------------------------------------

export type CreateImportResult =
  | { outcome: 'created'; meta: PlainItem; files: PlainItem[] }
  | { outcome: 'replay'; meta: PlainItem; files: PlainItem[] }
  /** Same id with another body, or an expired `META` not yet removed by TTL: 409 `idempotency_key_reused`. */
  | { outcome: 'key_reused' };

/**
 * `TransactWriteItems` [Put META (`attribute_not_exists(PK)`), Put <= 10 FILE#] = <= 11 items. A cancellation on META is
 * read through `ddb-errors.ts`: same owner and same `requestHash` and not expired = replay; anything else of the owner =
 * `key_reused`; another owner = `NotFoundError` (cannot happen: the id derives from the sub).
 */
export async function createImport(input: {
  meta: PlainItem;
  files: readonly PlainItem[];
}): Promise<CreateImportResult> {
  const sub = String(input.meta.ownerId);
  const importId = String(input.meta.PK).replace(/^IMPORT#/, '');
  if (input.files.length > IMPORT_LIMITS.maxFiles) throw new RangeError('too many files');
  const items: TransactItem[] = [
    {
      Put: {
        TableName: mainTableName(),
        Item: input.meta,
        ConditionExpression: 'attribute_not_exists(PK)',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    ...input.files.map((file): TransactItem => ({
      Put: {
        TableName: mainTableName(),
        Item: file,
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    })),
  ];
  try {
    await transact(items);
    return { outcome: 'created', meta: input.meta, files: [...input.files] };
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (!failedCondition(reasons, 0)) throw err;
    const existing = reasons[0]?.item ?? (await getImportMetaAny(importId, { now: new Date(0) }));
    if (existing?.ownerId !== sub) throw new NotFoundError();
    const stale = expired(existing, new Date());
    if (stale || existing.requestHash !== input.meta.requestHash) return { outcome: 'key_reused' };
    const detail = await getImportDetail(sub, importId);
    if (detail === undefined) return { outcome: 'key_reused' };
    return { outcome: 'replay', meta: detail.meta, files: detail.files };
  }
}

// ---------------------------------------------------------------------------
// Submit (step 2)
// ---------------------------------------------------------------------------

export interface SubmitInput {
  sub: string;
  importId: string;
  /** Strongly consistent `META` read by the service (its `createdAt` drives the 30-day TTL). */
  meta: PlainItem;
  files: readonly PlainItem[];
  expectedVersion: number;
  /** Upload `FILE#` ids with no staging object (`findMissingUploads`). */
  missingFileIds: readonly string[];
  pins: { processor: string; modelId: string; configVersion: string; promptVersion: string };
  quotaMonth: string;
  monthlyLimit: number;
  now: Date;
}

export type SubmitResult =
  | { outcome: 'submitted'; status: 'queued' | 'failed' }
  | { outcome: 'not_found' }
  | { outcome: 'not_draft'; current: PlainItem | undefined }
  | { outcome: 'version_conflict'; current: PlainItem | undefined }
  | { outcome: 'quota_exceeded'; usage: QuotaUsage }
  /** A file left `uploading` between the S3 listing and the transaction: list again. */
  | { outcome: 'files_changed' };

/**
 * `TransactWriteItems` [Update META (`draft` and `version` -> `queued`, pins, `quotaMonth`, `expiresAt = createdAt + 30 d`,
 * `ADD filesPending -missing, version 1`), Update QUOTA (reserve under the limit), Update each FILE#] = <= 12 items.
 * Every file missing: the same transaction ends the import `failed: upload_missing` with no reservation. The trigger
 * (`trigger.ts`) is applied by the caller afterwards.
 */
export async function submitImport(input: SubmitInput): Promise<SubmitResult> {
  const missing = new Set(input.missingFileIds);
  const created = Date.parse(String(input.meta.createdAt));
  const expiresAt = Math.floor(created / 1000) + ttl.unconfirmedImport;
  const allMissing = input.files.length > 0 && input.files.every((f) => missing.has(fileIdOf(f)));
  const nowIso = input.now.toISOString();

  const setParts = [
    '#status = :next',
    '#submittedAt = :now',
    '#lastProgressAt = :now',
    '#expiresAt = :exp',
  ];
  const names: Record<string, string> = {
    '#status': 'status',
    '#submittedAt': 'submittedAt',
    '#lastProgressAt': 'lastProgressAt',
    '#expiresAt': 'expiresAt',
    '#filesPending': 'filesPending',
    '#version': 'version',
    '#ownerId': 'ownerId',
  };
  const values: Record<string, unknown> = {
    ':next': allMissing ? 'failed' : 'queued',
    ':now': nowIso,
    ':exp': expiresAt,
    ':minusMissing': -missing.size,
    ':one': 1,
    ':draft': 'draft',
    ':v': input.expectedVersion,
    ':sub': input.sub,
  };
  if (allMissing) {
    setParts.push('#reason = :reason');
    names['#reason'] = 'reason';
    values[':reason'] = 'upload_missing';
  } else {
    const pins = setClause(input.pins, 'p');
    setParts.push(...pins.parts, '#quotaMonth = :quotaMonth');
    Object.assign(names, pins.names, { '#quotaMonth': 'quotaMonth' });
    Object.assign(values, pins.values, { ':quotaMonth': input.quotaMonth });
  }
  const items: TransactItem[] = [
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression: `SET ${setParts.join(', ')} ADD #filesPending :minusMissing, #version :one`,
        ConditionExpression: '#status = :draft AND #version = :v AND #ownerId = :sub',
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
  ];
  if (!allMissing) {
    items.push(
      reserveQuotaItem({
        sub: input.sub,
        month: input.quotaMonth,
        limit: input.monthlyLimit,
        now: input.now,
      }),
    );
  }
  const fileOffset = items.length;
  for (const file of input.files) {
    const isMissing = missing.has(fileIdOf(file));
    items.push({
      Update: {
        TableName: mainTableName(),
        Key: keys.importFile(input.importId, fileIdOf(file)),
        UpdateExpression: isMissing
          ? 'SET #expiresAt = :exp, #status = :failed, #reason = :reason'
          : 'SET #expiresAt = :exp',
        ConditionExpression: isMissing
          ? 'attribute_exists(PK) AND #status = :uploading'
          : 'attribute_exists(PK)',
        ExpressionAttributeNames: {
          '#expiresAt': 'expiresAt',
          ...(isMissing && { '#status': 'status', '#reason': 'reason' }),
        },
        ExpressionAttributeValues: {
          ':exp': expiresAt,
          ...(isMissing && {
            ':failed': 'failed',
            ':reason': 'upload_missing',
            ':uploading': 'uploading',
          }),
        },
      },
    });
  }
  if (items.length > 12) throw new RangeError('submit transaction too large');
  try {
    await transact(items);
    return { outcome: 'submitted', status: allMissing ? 'failed' : 'queued' };
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (failedCondition(reasons, 0)) {
      const current = reasons[0]?.item;
      if (current === undefined) return { outcome: 'not_found' };
      return current.status !== 'draft'
        ? { outcome: 'not_draft', current }
        : { outcome: 'version_conflict', current };
    }
    if (!allMissing && failedCondition(reasons, 1)) {
      return { outcome: 'quota_exceeded', usage: usageOf(reasons[1]?.item) };
    }
    if (reasons.slice(fileOffset).some((r) => r.code === 'ConditionalCheckFailed')) {
      return { outcome: 'files_changed' };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Preparation (step 3)
// ---------------------------------------------------------------------------

const FILE_PREPARED_ATTRIBUTES: ReadonlySet<string> = new Set([
  'status',
  'reason',
  'mime',
  'sizeBytes',
  'sourceSha256',
  'pages',
  'pageSizes',
  'preparedAt',
]);

export type ClaimFileResult =
  | { outcome: 'claimed'; file: PlainItem }
  | { outcome: 'not_claimed'; current: PlainItem | undefined };

/** `uploading -> checking` (or a takeover of a `checking` file older than 150 s) with the staging `VersionId` (006 D25). */
export async function claimFileForPreparation(input: {
  importId: string;
  fileId: string;
  stagingVersionId: string;
  now: Date;
}): Promise<ClaimFileResult> {
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.importFile(input.importId, input.fileId),
        UpdateExpression: 'SET #status = :checking, #stagingVersionId = :ver, #checkingAt = :now',
        ConditionExpression:
          'attribute_exists(PK) AND (#status = :uploading OR (#status = :checking AND #checkingAt < :stale))',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#stagingVersionId': 'stagingVersionId',
          '#checkingAt': 'checkingAt',
        },
        ExpressionAttributeValues: {
          ':checking': 'checking',
          ':uploading': 'uploading',
          ':ver': input.stagingVersionId,
          ':now': input.now.toISOString(),
          ':stale': new Date(input.now.getTime() - FILE_CHECKING_TAKEOVER_MS).toISOString(),
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'claimed', file: out.Attributes as PlainItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return { outcome: 'not_claimed', current: conditionFailedItem(err) };
  }
}

export type PrepareFileResult =
  | { outcome: 'prepared' }
  /** The import is discarded or expired (META condition failed): the caller deletes staging and outputs. */
  | { outcome: 'gone' }
  /** Another attempt took the file over (`status`/`stagingVersionId` changed). */
  | { outcome: 'fenced'; current: PlainItem | undefined };

/**
 * `TransactWriteItems` [Update FILE# fenced on `status = checking AND stagingVersionId`, Update META
 * `ADD filesPending -1, pageCount :n` on `status IN (draft, queued)`], 2 items, no `version` bump. A failed file passes
 * `pageCount: 0` (it still decrements `filesPending`, otherwise the import never triggers). The trigger follows.
 */
export async function completeFilePreparation(input: {
  sub: string;
  importId: string;
  fileId: string;
  stagingVersionId: string;
  attributes: Record<string, unknown>;
  pageCount: number;
}): Promise<PrepareFileResult> {
  // Parallel file preparations of one import all update the same META item: retry a TransactionConflict a few times.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await completeFilePreparationOnce(input);
    } catch (err) {
      if (!isTransactionCanceled(err) || !hasRetryableCancellation(err) || attempt >= 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt + Math.random() * 50));
    }
  }
}

async function completeFilePreparationOnce(input: {
  sub: string;
  importId: string;
  fileId: string;
  stagingVersionId: string;
  attributes: Record<string, unknown>;
  pageCount: number;
}): Promise<PrepareFileResult> {
  const set = setClause(input.attributes, 'a', FILE_PREPARED_ATTRIBUTES);
  if (set.parts.length === 0) throw new TypeError('no attributes to write');
  try {
    await transact([
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.importFile(input.importId, input.fileId),
          UpdateExpression: `SET ${set.parts.join(', ')}`,
          ConditionExpression: '#fstatus = :checking AND #fver = :ver',
          ExpressionAttributeNames: {
            ...set.names,
            '#fstatus': 'status',
            '#fver': 'stagingVersionId',
          },
          ExpressionAttributeValues: {
            ...set.values,
            ':checking': 'checking',
            ':ver': input.stagingVersionId,
          },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.import(input.importId),
          UpdateExpression: 'ADD #filesPending :minusOne, #pageCount :n',
          ConditionExpression:
            'attribute_exists(PK) AND #ownerId = :sub AND #status IN (:draft, :queued)',
          ExpressionAttributeNames: {
            '#filesPending': 'filesPending',
            '#pageCount': 'pageCount',
            '#ownerId': 'ownerId',
            '#status': 'status',
          },
          ExpressionAttributeValues: {
            ':minusOne': -1,
            ':n': input.pageCount,
            ':sub': input.sub,
            ':draft': 'draft',
            ':queued': 'queued',
          },
        },
      },
    ]);
    return { outcome: 'prepared' };
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (failedCondition(reasons, 1)) return { outcome: 'gone' };
    if (failedCondition(reasons, 0)) return { outcome: 'fenced', current: reasons[0]?.item };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Worker: claim, lease, progress, discard race (steps 5 and 6)
// ---------------------------------------------------------------------------

export type ClaimRunResult =
  | { outcome: 'claimed'; meta: PlainItem }
  | { outcome: 'not_claimed'; current: PlainItem | undefined };

/**
 * D2 + D4: `queued` or (`processing` with an expired lease or the same request id), and `continuation <= :c` (a late
 * retry of an older run cannot claim next to its own continuation). No `version` bump. A failed claim ends the run quietly.
 */
export async function claimRun(input: {
  importId: string;
  requestId: string;
  continuation: number;
  now: Date;
}): Promise<ClaimRunResult> {
  const nowIso = input.now.toISOString();
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression:
          'SET #status = :processing, #rid = :rid, #lease = :lease, #lastProgressAt = :now, #cont = :c',
        ConditionExpression:
          'attribute_exists(PK) AND (#status = :queued OR (#status = :processing AND (#lease < :now OR #rid = :rid))) AND (attribute_not_exists(#cont) OR #cont <= :c)',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#rid': 'workerRequestId',
          '#lease': 'leaseUntil',
          '#lastProgressAt': 'lastProgressAt',
          '#cont': 'continuation',
        },
        ExpressionAttributeValues: {
          ':processing': 'processing',
          ':queued': 'queued',
          ':rid': input.requestId,
          ':lease': new Date(input.now.getTime() + WORKER_LEASE_MS).toISOString(),
          ':now': nowIso,
          ':c': input.continuation,
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'claimed', meta: out.Attributes as PlainItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return { outcome: 'not_claimed', current: conditionFailedItem(err) };
  }
}

export interface RunState {
  exists: boolean;
  status?: ImportStatus;
  workerRequestId?: string;
  continuation: number;
}

/** Post-batch re-read (007-R): `GetItem META` strongly consistent, projection `status, workerRequestId, continuation`. */
export async function readRunState(importId: string): Promise<RunState> {
  const out = await getDocClient().send(
    new GetCommand({
      TableName: mainTableName(),
      Key: keys.import(importId),
      ConsistentRead: true,
      ProjectionExpression: '#status, #rid, #cont',
      ExpressionAttributeNames: {
        '#status': 'status',
        '#rid': 'workerRequestId',
        '#cont': 'continuation',
      },
    }),
  );
  const item = out.Item;
  if (item === undefined) return { exists: false, continuation: 0 };
  return {
    exists: true,
    ...(typeof item.status === 'string' && { status: item.status as ImportStatus }),
    ...(typeof item.workerRequestId === 'string' && { workerRequestId: item.workerRequestId }),
    continuation: typeof item.continuation === 'number' ? item.continuation : 0,
  };
}

/** The run still owns the import (`processing` with its own request id). When `discarded`, the caller deletes its batch. */
export const runIsCurrent = (state: RunState, requestId: string): boolean =>
  state.exists && state.status === 'processing' && state.workerRequestId === requestId;

/** One `SET lastProgressAt` per page batch (and the lease extension), fenced on the request id. False when lost. */
export async function recordProgress(input: {
  importId: string;
  requestId: string;
  now: Date;
}): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression: 'SET #lastProgressAt = :now, #lease = :lease',
        ConditionExpression: 'attribute_exists(PK) AND #status = :processing AND #rid = :rid',
        ExpressionAttributeNames: {
          '#lastProgressAt': 'lastProgressAt',
          '#lease': 'leaseUntil',
          '#status': 'status',
          '#rid': 'workerRequestId',
        },
        ExpressionAttributeValues: {
          ':now': input.now.toISOString(),
          ':lease': new Date(input.now.getTime() + WORKER_LEASE_MS).toISOString(),
          ':processing': 'processing',
          ':rid': input.requestId,
        },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/**
 * Continuation: `continuation = n + 1` and the lease released in the same update, **before** the run invokes itself, so a
 * late retry of this older run (`continuation <= :c` fails) cannot claim next to its successor (D4).
 */
export async function releaseForContinuation(input: {
  importId: string;
  requestId: string;
  nextContinuation: number;
  now: Date;
}): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression: 'SET #cont = :next, #lease = :now, #lastProgressAt = :now',
        ConditionExpression: 'attribute_exists(PK) AND #status = :processing AND #rid = :rid',
        ExpressionAttributeNames: {
          '#cont': 'continuation',
          '#lease': 'leaseUntil',
          '#lastProgressAt': 'lastProgressAt',
          '#status': 'status',
          '#rid': 'workerRequestId',
        },
        ExpressionAttributeValues: {
          ':next': input.nextContinuation,
          ':now': input.now.toISOString(),
          ':processing': 'processing',
          ':rid': input.requestId,
        },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Worker: PAGE#, PROP#, batch writes (steps 6 and 8), AISPEND (R-4)
// ---------------------------------------------------------------------------

export type PutPageResult = { outcome: 'written' } | { outcome: 'too_large'; bytes: number };

/**
 * Plain `PutItem` of a `PAGE#` checkpoint (overwritten only by a re-extraction of the same page). The marshalled size is
 * checked first: above 64 KB the page must be failed `ai_invalid_output` by the caller and nothing is written.
 */
export async function putPageResult(input: {
  importId: string;
  fileId: string;
  page: number;
  attributes: Record<string, unknown>;
}): Promise<PutPageResult> {
  const item: PlainItem = {
    ...keys.importPageResult(input.importId, input.fileId, input.page),
    entityType: IMPORT_ENTITY.page,
    ...input.attributes,
    fileId: input.fileId,
    page: input.page,
  };
  const bytes = dynamoItemSize(item);
  if (bytes > PAGE_RESULT_HARD_LIMIT_BYTES) return { outcome: 'too_large', bytes };
  await getDocClient().send(new PutCommand({ TableName: mainTableName(), Item: item }));
  return { outcome: 'written' };
}

/** True when a proposal item fits the 6 KB cap (the worker trims `sources` first, then drops the proposal). */
export const proposalFitsCap = (item: PlainItem): boolean =>
  dynamoItemSize(item) <= IMPORT_LIMITS.proposalMaxBytes;

let batchSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
let random = Math.random;

/** Test hooks of the BatchWrite backoff. */
export const setBatchWriteHooks = (hooks: {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}): void => {
  if (hooks.sleep !== undefined) batchSleep = hooks.sleep;
  if (hooks.random !== undefined) random = hooks.random;
};

type WriteRequest =
  { PutRequest: { Item: PlainItem } } | { DeleteRequest: { Key: Record<string, unknown> } };

/**
 * `BatchWriteItem`, 25 per call, **sequential**; `UnprocessedItems` are retried with exponential backoff (base 100 ms,
 * factor 2, cap 5 s, full jitter) for at most 8 tries per call. Still unprocessed: throws `ServiceUnavailableError` (the
 * Lambda async retry re-runs with the same request id; every put is a deterministic overwrite, so a re-run converges).
 */
export async function batchWriteSequential(requests: readonly WriteRequest[]): Promise<void> {
  const table = mainTableName();
  for (let i = 0; i < requests.length; i += BATCH_SIZE) {
    let pending: WriteRequest[] = requests.slice(i, i + BATCH_SIZE);
    for (let attempt = 1; pending.length > 0; attempt += 1) {
      const out = await getDocClient().send(
        new BatchWriteCommand({ RequestItems: { [table]: pending } }),
      );
      pending = (out.UnprocessedItems?.[table] as WriteRequest[] | undefined) ?? [];
      if (pending.length === 0) break;
      if (attempt >= BATCH_WRITE_MAX_TRIES) throw new ServiceUnavailableError();
      await batchSleep(Math.floor(random() * Math.min(5000, 100 * 2 ** (attempt - 1))));
    }
  }
}

/** Puts the items (sequential BatchWrite). */
export const batchPut = (items: readonly PlainItem[]): Promise<void> =>
  batchWriteSequential(items.map((Item) => ({ PutRequest: { Item } })));

/** Deletes the given keys of one import partition (sequential BatchWrite). */
export const batchDeleteByKeys = (importId: string, sks: readonly string[]): Promise<void> =>
  batchWriteSequential(
    sks.map((SK) => ({ DeleteRequest: { Key: { PK: keys.import(importId).PK, SK } } })),
  );

/** Keys (`SK`) of the `PROP#` items already stored (007-S, projection `SK`). */
export async function listProposalKeys(importId: string): Promise<string[]> {
  const items = await queryPartition({
    importId,
    prefix: 'PROP#',
    consistent: true,
    projection: { expression: '#sk', names: { '#sk': 'SK' } },
  });
  return items.map((i) => String(i.SK));
}

/**
 * Writes the proposals of a run and deletes the stale `PROP#` keys of a re-run (merged proposals take the id of their
 * first source, so a newly extracted page can change it). At most 200 proposals per import.
 */
export async function replaceProposals(
  importId: string,
  proposals: readonly PlainItem[],
): Promise<{ written: number; deleted: number }> {
  if (proposals.length > MAX_PROPOSALS_PER_IMPORT) throw new RangeError('too many proposals');
  for (const p of proposals) {
    if (!proposalFitsCap(p)) throw new RangeError('proposal too large');
  }
  const wanted = new Set(proposals.map((p) => String(p.SK)));
  await batchPut(proposals);
  const stale = (await listProposalKeys(importId)).filter((sk) => !wanted.has(sk));
  if (stale.length > 0) await batchDeleteByKeys(importId, stale);
  return { written: proposals.length, deleted: stale.length };
}

const MODEL_ID = /^[A-Za-z0-9._:/-]{1,128}$/;

/**
 * `AISPEND#<month>/TOTAL`: one `UpdateItem` per worker run with the run's totals, flat per-model attributes
 * `usd:<modelId>` / `pages:<modelId>` (an `ADD` inside a missing map would fail). Skipped when no page was billed.
 */
export async function addSpend(input: {
  month: string;
  modelId: string;
  costMicroUsd: number;
  pagesBilled: number;
  now: Date;
}): Promise<boolean> {
  if (input.pagesBilled <= 0) return false;
  if (!MODEL_ID.test(input.modelId)) throw new TypeError('invalid model id');
  await getDocClient().send(
    new UpdateCommand({
      TableName: mainTableName(),
      Key: keys.aiSpend(input.month),
      UpdateExpression:
        'ADD #spent :c, #pages :n, #mUsd :c, #mPages :n SET #et = if_not_exists(#et, :et), #upd = :now, #exp = if_not_exists(#exp, :exp)',
      ExpressionAttributeNames: {
        '#spent': 'spentMicroUsd',
        '#pages': 'pages',
        '#mUsd': `usd:${input.modelId}`,
        '#mPages': `pages:${input.modelId}`,
        '#et': 'entityType',
        '#upd': 'updatedAt',
        '#exp': 'expiresAt',
      },
      ExpressionAttributeValues: {
        ':c': input.costMicroUsd,
        ':n': input.pagesBilled,
        ':et': IMPORT_ENTITY.spend,
        ':now': input.now.toISOString(),
        ':exp': quotaExpiresAt(input.month),
      },
    }),
  );
  return true;
}

/** `GetItem` of the month's spend (eventual, for the 60-s cached guard). */
export async function getSpend(
  month: string,
): Promise<{ spentMicroUsd: number; pages: number } | undefined> {
  const out = await getDocClient().send(
    new GetCommand({ TableName: mainTableName(), Key: keys.aiSpend(month), ConsistentRead: false }),
  );
  if (out.Item === undefined) return undefined;
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
  return { spentMicroUsd: n(out.Item.spentMicroUsd), pages: n(out.Item.pages) };
}

// ---------------------------------------------------------------------------
// Finalise (step 7)
// ---------------------------------------------------------------------------

export type FinaliseOutcome = 'ready_for_review' | 'partially_completed' | 'failed';

export type FinaliseResult = { outcome: 'finalised' } | { outcome: 'not_current' };

/**
 * `TransactWriteItems` [Update META (status, `readyAt`, `groups`, `ADD version 1`, `REMOVE leaseUntil`, fenced on
 * `status = processing AND workerRequestId`), Update QUOTA] = 2 items.
 * - ready / partial, first time: `importsCommitted + 1, pages` and `quotaCommitted = true`; after a retry: `pages` only;
 * - failed with the reservation held: `importsCounted - 1` (unconditioned) and `quotaReleased = true`;
 * - failed after a commit, or already released: META only.
 * A Lambda retry of the same run after a committed finalise fails the status condition: idempotent.
 */
export async function finaliseImport(input: {
  sub: string;
  importId: string;
  /** `META` as claimed or re-read by the run (flags and `quotaMonth`). */
  meta: PlainItem;
  requestId: string;
  outcome: FinaliseOutcome;
  reason?: ImportFailReason | undefined;
  groups?: readonly Record<string, unknown>[] | undefined;
  /** Pages to add to the quota: all pages the first time, only the newly extracted ones after a retry. */
  pages: number;
  now: Date;
}): Promise<FinaliseResult> {
  const committed = input.meta.quotaCommitted === true;
  const released = input.meta.quotaReleased === true;
  const month = typeof input.meta.quotaMonth === 'string' ? input.meta.quotaMonth : undefined;
  const nowIso = input.now.toISOString();
  const setParts = ['#status = :next', '#lastProgressAt = :now'];
  const names: Record<string, string> = {
    '#status': 'status',
    '#lastProgressAt': 'lastProgressAt',
    '#rid': 'workerRequestId',
    '#lease': 'leaseUntil',
    '#version': 'version',
  };
  const values: Record<string, unknown> = {
    ':next': input.outcome,
    ':now': nowIso,
    ':processing': 'processing',
    ':rid': input.requestId,
    ':one': 1,
  };
  let condition = '#status = :processing AND #rid = :rid';
  const quotaItems: TransactItem[] = [];
  if (input.outcome !== 'failed') {
    setParts.push('#readyAt = :now');
    names['#readyAt'] = 'readyAt';
    if (input.groups !== undefined) {
      setParts.push('#groups = :groups');
      names['#groups'] = 'groups';
      values[':groups'] = storableGroups(input.groups);
    }
    if (month !== undefined) {
      if (!committed) {
        setParts.push('#committed = :true');
        names['#committed'] = 'quotaCommitted';
        values[':true'] = true;
        condition += ' AND attribute_not_exists(#committed)';
      }
      quotaItems.push(
        commitQuotaItem({
          sub: input.sub,
          month,
          pages: input.pages,
          firstCommit: !committed,
          now: input.now,
        }),
      );
    }
  } else {
    setParts.push('#reason = :reason');
    names['#reason'] = 'reason';
    values[':reason'] = input.reason ?? 'all_files_failed';
    if (!committed && !released && month !== undefined) {
      setParts.push('#released = :true');
      names['#released'] = 'quotaReleased';
      values[':true'] = true;
      condition += ' AND attribute_not_exists(#released)';
      quotaItems.push(releaseQuotaItem({ sub: input.sub, month, now: input.now }));
    }
  }
  try {
    await transact([
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.import(input.importId),
          UpdateExpression: `SET ${setParts.join(', ')} ADD #version :one REMOVE #lease`,
          ConditionExpression: condition,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        },
      },
      ...quotaItems,
    ]);
    return { outcome: 'finalised' };
  } catch (err) {
    if (isTransactionCanceled(err) && failedCondition(cancellationReasons(err), 0)) {
      return { outcome: 'not_current' };
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// META patches and retry (steps 8 and 9)
// ---------------------------------------------------------------------------

const META_PATCH_ATTRIBUTES: ReadonlySet<string> = new Set(['groups', 'keepOriginals']);

export type PatchResult =
  | { outcome: 'updated'; item: PlainItem }
  | { outcome: 'conflict'; current: PlainItem }
  | { outcome: 'not_found' };

/**
 * Client-visible `META` change (PATCH groups, resolutions, `keepOriginals`; accept-remaining): `version = :v` and the
 * stored status in `statuses`, bumps `version`. `groups` never stores a `label`.
 */
export async function patchImportMeta(input: {
  sub: string;
  importId: string;
  expectedVersion: number;
  statuses: readonly ImportStatus[];
  set: Record<string, unknown>;
  now: Date;
}): Promise<PatchResult> {
  const attrs = {
    ...input.set,
    ...(input.set.groups !== undefined && {
      groups: storableGroups(input.set.groups as Record<string, unknown>[]),
    }),
  };
  const set = setClause(attrs, 'a', META_PATCH_ATTRIBUTES);
  const statusNames = input.statuses.map((_, i) => `:s${i}`);
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression: `SET ${[...set.parts, '#lastProgressAt = :now'].join(', ')} ADD #version :one`,
        ConditionExpression: `attribute_exists(PK) AND #ownerId = :sub AND #version = :v AND #status IN (${statusNames.join(', ')})`,
        ExpressionAttributeNames: {
          ...set.names,
          '#lastProgressAt': 'lastProgressAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
          '#status': 'status',
        },
        ExpressionAttributeValues: {
          ...set.values,
          ':now': input.now.toISOString(),
          ':one': 1,
          ':sub': input.sub,
          ':v': input.expectedVersion,
          ...Object.fromEntries(input.statuses.map((s, i) => [`:s${i}`, s])),
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'updated', item: out.Attributes as PlainItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    const current = conditionFailedItem(err);
    return current?.ownerId !== input.sub
      ? { outcome: 'not_found' }
      : { outcome: 'conflict', current };
  }
}

export type RetryResult =
  | { outcome: 'queued'; reserved: boolean }
  | { outcome: 'not_found' }
  | { outcome: 'conflict'; current: PlainItem | undefined }
  | { outcome: 'quota_exceeded'; usage: QuotaUsage };

/**
 * Retry (CL-26): `TransactWriteItems` [Update META (`status = :from AND version = :v` -> `queued`, `REMOVE quotaReleased,
 * triggeredAt, continuation, reason, workerRequestId, leaseUntil`, `ADD version 1`), Update QUOTA] then the caller resets
 * the failed pages (`resetFailedPages`) and triggers. The reservation is taken only when `needsReservation(meta)` (a stored
 * `failed` import whose reservation was released or never made); `partially_completed` and a derived timeout keep theirs.
 * `meta` is the strongly consistent read; `fromStatus` is the **stored** status.
 */
export async function retryImport(input: {
  sub: string;
  importId: string;
  meta: PlainItem;
  expectedVersion: number;
  currentMonth: string;
  monthlyLimit: number;
  now: Date;
}): Promise<RetryResult> {
  const reserve = needsReservation(input.meta);
  const nowIso = input.now.toISOString();
  const items: TransactItem[] = [
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression: reserve
          ? 'SET #status = :queued, #lastProgressAt = :now, #quotaMonth = :month ADD #version :one REMOVE #released, #triggeredAt, #cont, #reason, #rid, #lease'
          : 'SET #status = :queued, #lastProgressAt = :now ADD #version :one REMOVE #released, #triggeredAt, #cont, #reason, #rid, #lease',
        ConditionExpression: '#status = :from AND #version = :v AND #ownerId = :sub',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#lastProgressAt': 'lastProgressAt',
          '#version': 'version',
          '#released': 'quotaReleased',
          '#triggeredAt': 'triggeredAt',
          '#cont': 'continuation',
          '#reason': 'reason',
          '#rid': 'workerRequestId',
          '#lease': 'leaseUntil',
          '#ownerId': 'ownerId',
          ...(reserve && { '#quotaMonth': 'quotaMonth' }),
        },
        ExpressionAttributeValues: {
          ':queued': 'queued',
          ':from': input.meta.status,
          ':now': nowIso,
          ':one': 1,
          ':v': input.expectedVersion,
          ':sub': input.sub,
          ...(reserve && { ':month': input.currentMonth }),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
  ];
  if (reserve) {
    items.push(
      reserveQuotaItem({
        sub: input.sub,
        month: input.currentMonth,
        limit: input.monthlyLimit,
        now: input.now,
      }),
    );
  }
  try {
    await transact(items);
    return { outcome: 'queued', reserved: reserve };
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (failedCondition(reasons, 0)) {
      const current = reasons[0]?.item;
      return current?.ownerId !== input.sub
        ? { outcome: 'not_found' }
        : { outcome: 'conflict', current };
    }
    if (reserve && failedCondition(reasons, 1)) {
      return { outcome: 'quota_exceeded', usage: usageOf(reasons[1]?.item) };
    }
    throw err;
  }
}

/** Retry step: `SET attempts = 0` on each failed `PAGE#` (<= 30 single updates; pages without a `done` checkpoint rerun). */
export async function resetFailedPages(
  importId: string,
  pageSks: readonly string[],
): Promise<void> {
  for (const SK of pageSks) {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.import(importId).PK, SK },
        UpdateExpression: 'SET #attempts = :zero',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: { '#attempts': 'attempts' },
        ExpressionAttributeValues: { ':zero': 0 },
      }),
    );
  }
}

/**
 * CR-007-01: a file whose preparation never completed (scan event never delivered, doc-processor out of retries) is ended
 * `upload_missing` and leaves the pending count in ONE transaction [FILE# `uploading|checking` -> `failed`, META
 * `filesPending - 1`, only while the import is `queued` and `filesPending > 0`]. Returns `false` when the file moved on
 * meanwhile (a preparation won the race) or the import is no longer queued: nothing is written then.
 */
export async function failStaleFile(importId: string, fileId: string, now: Date): Promise<boolean> {
  try {
    await transact([
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.importFile(importId, fileId),
          UpdateExpression: 'SET #status = :failed, #reason = :reason',
          // CR-007-19: a `checking` file is lost only when its claim is older than the takeover window (not being prepared now)
          ConditionExpression:
            'attribute_exists(PK) AND (#status = :uploading OR (#status = :checking AND (attribute_not_exists(#checkingAt) OR #checkingAt < :stale)))',
          ExpressionAttributeNames: {
            '#status': 'status',
            '#reason': 'reason',
            '#checkingAt': 'checkingAt',
          },
          ExpressionAttributeValues: {
            ':failed': 'failed',
            ':reason': 'upload_missing',
            ':uploading': 'uploading',
            ':checking': 'checking',
            ':stale': new Date(now.getTime() - FILE_CHECKING_TAKEOVER_MS).toISOString(),
          },
        },
      },
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.import(importId),
          UpdateExpression: 'ADD #filesPending :minusOne',
          ConditionExpression:
            'attribute_exists(PK) AND #status = :queued AND #filesPending > :zero',
          ExpressionAttributeNames: { '#filesPending': 'filesPending', '#status': 'status' },
          ExpressionAttributeValues: { ':minusOne': -1, ':queued': 'queued', ':zero': 0 },
        },
      },
    ]);
    return true;
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    return false;
  }
}

// ---------------------------------------------------------------------------
// PROP# and RPROP# updates (007-F, 007-V)
// ---------------------------------------------------------------------------

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

export type ChildUpdateResult =
  | { outcome: 'updated'; item: PlainItem }
  | { outcome: 'conflict'; current: PlainItem }
  | { outcome: 'not_found' };

async function updateVersionedChild(input: {
  importId: string;
  sk: string;
  expectedVersion: number;
  set?: Record<string, unknown> | undefined;
  /** `edited.<field>` entries; field names are validated, then aliased. */
  setEdited?: Record<string, unknown> | undefined;
  remove?: readonly string[] | undefined;
  requireDecision?: string | undefined;
}): Promise<ChildUpdateResult> {
  const set = setClause(input.set ?? {}, 'a');
  const parts = [...set.parts];
  const names: Record<string, string> = { ...set.names, '#version': 'version' };
  const values: Record<string, unknown> = { ...set.values, ':one': 1, ':v': input.expectedVersion };
  const edited = Object.entries(input.setEdited ?? {}).filter(([, v]) => v !== undefined);
  if (edited.length > 0) {
    names['#edited'] = 'edited';
    edited.forEach(([field, value], i) => {
      if (!FIELD_NAME.test(field)) throw new TypeError('invalid field name');
      names[`#e${i}`] = field;
      values[`:e${i}`] = value;
      parts.push(`#edited.#e${i} = :e${i}`);
    });
  }
  const remove = removeClause(input.remove ?? [], 'r');
  Object.assign(names, remove.names);
  let condition = 'attribute_exists(PK) AND #version = :v';
  if (input.requireDecision !== undefined) {
    names['#decision'] = 'decision';
    values[':decision'] = input.requireDecision;
    condition += ' AND #decision = :decision';
  }
  const expression = [
    parts.length > 0 ? `SET ${parts.join(', ')}` : '',
    'ADD #version :one',
    remove.parts.length > 0 ? `REMOVE ${remove.parts.join(', ')}` : '',
  ]
    .filter((p) => p !== '')
    .join(' ');
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.import(input.importId).PK, SK: input.sk },
        UpdateExpression: expression,
        ConditionExpression: condition,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'updated', item: out.Attributes as PlainItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    const current = conditionFailedItem(err);
    return current === undefined ? { outcome: 'not_found' } : { outcome: 'conflict', current };
  }
}

/** Proposal autosave, decision, duplicate refresh: `version = :v`, bumps `version`. `requireDecision` for the refresh. */
export const updateProposal = (input: {
  importId: string;
  sk: string;
  expectedVersion: number;
  set?: Record<string, unknown> | undefined;
  setEdited?: Record<string, unknown> | undefined;
  remove?: readonly string[] | undefined;
  requireDecision?: string | undefined;
}): Promise<ChildUpdateResult> => updateVersionedChild(input);

/** Reminder proposal decision (007-V): only while `undecided`. */
export const updateReminderProposal = (input: {
  importId: string;
  sk: string;
  expectedVersion: number;
  set: Record<string, unknown>;
}): Promise<ChildUpdateResult> => updateVersionedChild({ ...input, requireDecision: 'undecided' });

// ---------------------------------------------------------------------------
// Discard (step 10)
// ---------------------------------------------------------------------------

export type DiscardStartResult =
  | { outcome: 'discarded'; releasedQuota: boolean }
  | { outcome: 'not_found' }
  | { outcome: 'conflict'; current: PlainItem | undefined };

/**
 * (a) `TransactWriteItems` [Update META (`status = :readStatus AND version = :v` -> `discarded`, `discardStep = children`,
 * `ADD version 1`; `expiresAt` unchanged), + Update QUOTA `importsCounted -1` with `META.quotaReleased` only for a stored
 * `queued`/`processing` import that still holds its reservation (CL-25)]. Refused for `confirming`/`confirmed`.
 */
export async function beginDiscard(input: {
  sub: string;
  importId: string;
  meta: PlainItem;
  expectedVersion: number;
  now: Date;
}): Promise<DiscardStartResult> {
  const readStatus = String(input.meta.status);
  if ((IMPORT_NO_DISCARD_STATUSES as readonly string[]).includes(readStatus)) {
    return { outcome: 'conflict', current: input.meta };
  }
  const release = discardReleasesQuota(input.meta);
  const items: TransactItem[] = [
    {
      Update: {
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression: release
          ? 'SET #status = :discarded, #step = :children, #released = :true, #lastProgressAt = :now ADD #version :one'
          : 'SET #status = :discarded, #step = :children, #lastProgressAt = :now ADD #version :one',
        ConditionExpression: release
          ? '#status = :read AND #version = :v AND #ownerId = :sub AND attribute_not_exists(#released) AND attribute_not_exists(#partial)'
          : '#status = :read AND #version = :v AND #ownerId = :sub AND attribute_not_exists(#partial)',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#step': 'discardStep',
          '#lastProgressAt': 'lastProgressAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
          '#partial': 'partialConfirm',
          ...(release && { '#released': 'quotaReleased' }),
        },
        ExpressionAttributeValues: {
          ':discarded': 'discarded',
          ':children': 'children',
          ':read': readStatus,
          ':now': input.now.toISOString(),
          ':one': 1,
          ':v': input.expectedVersion,
          ':sub': input.sub,
          ...(release && { ':true': true }),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
  ];
  if (release) {
    items.push(
      releaseQuotaItem({ sub: input.sub, month: String(input.meta.quotaMonth), now: input.now }),
    );
  }
  try {
    await transact(items);
    return { outcome: 'discarded', releasedQuota: release };
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    if (!failedCondition(reasons, 0)) throw err;
    const current = reasons[0]?.item;
    return current?.ownerId !== input.sub
      ? { outcome: 'not_found' }
      : { outcome: 'conflict', current };
  }
}

/** Every S3 key of one upload file of an import (staging, original and the page renditions). */
export function importFileS3Keys(
  sub: string,
  importId: string,
  fileId: string,
  pages?: number,
): string[] {
  const count =
    typeof pages === 'number' && Number.isInteger(pages) && pages >= 1
      ? Math.min(pages, IMPORT_LIMITS.maxPdfPages)
      : IMPORT_LIMITS.maxPdfPages;
  return [
    s3Keys.importStaging(sub, importId, fileId),
    s3Keys.importOriginal(sub, importId, fileId),
    ...Array.from({ length: count }, (_, i) => s3Keys.importPage(sub, importId, fileId, i + 1)),
  ];
}

/**
 * (b) Consistent query of the whole partition (all pages), `BatchWriteItem` deletes of every child (META excluded) and
 * S3 deletes of the upload files' deterministic keys. Throws on an unfinished delete so a repeated call resumes.
 */
export async function deleteImportChildren(
  sub: string,
  importId: string,
  deleteS3: (keys: readonly string[]) => Promise<void> = deleteObjects,
): Promise<{ deleted: number }> {
  const items = await queryPartition({
    importId,
    consistent: true,
    projection: {
      expression: '#sk, #fileId, #source, #pages',
      names: { '#sk': 'SK', '#fileId': 'fileId', '#source': 'source', '#pages': 'pages' },
    },
  });
  const children = items.filter((i) => i.SK !== 'META');
  const s3Objects = children
    .filter((i) => String(i.SK).startsWith('FILE#') && i.source === 'upload')
    .flatMap((i) =>
      importFileS3Keys(
        sub,
        importId,
        fileIdOf(i),
        typeof i.pages === 'number' ? i.pages : undefined,
      ),
    );
  if (children.length > 0)
    await batchDeleteByKeys(
      importId,
      children.map((i) => String(i.SK)),
    );
  if (s3Objects.length > 0) await deleteS3(s3Objects);
  return { deleted: children.length };
}

/** (c) `SET expiresAt = now + 1 d, discardStep = done` once the children are gone. False when no longer `discarded`. */
export async function finishDiscard(importId: string, now: Date): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(importId),
        UpdateExpression: 'SET #exp = :exp, #step = :done',
        ConditionExpression: 'attribute_exists(PK) AND #status = :discarded',
        ExpressionAttributeNames: {
          '#exp': 'expiresAt',
          '#step': 'discardStep',
          '#status': 'status',
        },
        ExpressionAttributeValues: {
          ':exp': epoch(now) + ttl.importDraft,
          ':done': 'done',
          ':discarded': 'discarded',
        },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/** Steps (b) and (c): also the resume of a repeated `DELETE` on a `discarded` import with `discardStep = children`. */
export async function completeDiscard(
  sub: string,
  importId: string,
  now: Date,
  deleteS3?: (keys: readonly string[]) => Promise<void>,
): Promise<void> {
  await deleteImportChildren(sub, importId, deleteS3);
  await finishDiscard(importId, now);
}

// ---------------------------------------------------------------------------
// Confirm (step 11)
// ---------------------------------------------------------------------------

export type StartConfirmResult =
  | { outcome: 'started' }
  /** Already `confirming`: the owner resumes without `If-Match`. */
  | { outcome: 'resumed' }
  | { outcome: 'not_found' }
  | { outcome: 'conflict'; current: PlainItem | undefined };

/** Step 1: `META` (`status IN (ready, partial)` and `version` -> `confirming`, `confirmProgress`, `ADD version 1`). */
export async function startConfirm(input: {
  sub: string;
  importId: string;
  meta: PlainItem;
  expectedVersion: number;
  total: number;
  now: Date;
}): Promise<StartConfirmResult> {
  if (input.meta.status === 'confirming') return { outcome: 'resumed' };
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression:
          'SET #status = :confirming, #progress = :progress, #lastProgressAt = :now, #pre = :pre ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND #ownerId = :sub AND #status IN (:ready, :partial) AND #version = :v',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#progress': 'confirmProgress',
          '#lastProgressAt': 'lastProgressAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
          '#pre': 'preConfirmStatus',
        },
        ExpressionAttributeValues: {
          ':confirming': 'confirming',
          // R-33: remembered so an abort restores `ready_for_review` or `partially_completed`
          ':pre': String(input.meta.status),
          ':progress': { step: 'start', done: 0, total: input.total },
          ':now': input.now.toISOString(),
          ':one': 1,
          ':sub': input.sub,
          ':ready': 'ready_for_review',
          ':partial': 'partially_completed',
          ':v': input.expectedVersion,
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'started' };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    const current = conditionFailedItem(err);
    if (current?.ownerId !== input.sub) return { outcome: 'not_found' };
    return current.status === 'confirming'
      ? { outcome: 'resumed' }
      : { outcome: 'conflict', current };
  }
}

/** `confirmProgress` (no `version` bump): every ~10 proposals and at the 7-s budget. */
export async function setConfirmProgress(
  importId: string,
  progress: { step: string; done: number; total: number },
  now: Date,
): Promise<void> {
  await getDocClient().send(
    new UpdateCommand({
      TableName: mainTableName(),
      Key: keys.import(importId),
      UpdateExpression: 'SET #progress = :progress, #lastProgressAt = :now',
      ConditionExpression: 'attribute_exists(PK) AND #status = :confirming',
      ExpressionAttributeNames: {
        '#progress': 'confirmProgress',
        '#lastProgressAt': 'lastProgressAt',
        '#status': 'status',
      },
      ExpressionAttributeValues: {
        ':progress': progress,
        ':now': now.toISOString(),
        ':confirming': 'confirming',
      },
    }),
  );
}

export type ClaimProposalResult =
  | { outcome: 'claimed'; item: PlainItem }
  /** A late autosave slipped in (version/decision changed) or the proposal is already `writing`/`done`: re-read it. */
  | { outcome: 'conflict'; current: PlainItem | undefined };

/**
 * Per-proposal claim (step 11.4): `SET confirmState = writing ADD version 1` with `version = :readVersion AND
 * decision = :readDecision`. Skipped by the caller when `confirmState` is already `writing`/`done` (resume).
 */
export async function claimProposalForConfirm(input: {
  importId: string;
  sk: string;
  version: number;
  decision: string;
}): Promise<ClaimProposalResult> {
  try {
    const out = await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.import(input.importId).PK, SK: input.sk },
        UpdateExpression: 'SET #state = :writing ADD #version :one',
        ConditionExpression:
          'attribute_exists(PK) AND #version = :v AND #decision = :d AND attribute_not_exists(#state)',
        ExpressionAttributeNames: {
          '#state': 'confirmState',
          '#version': 'version',
          '#decision': 'decision',
        },
        ExpressionAttributeValues: {
          ':writing': 'writing',
          ':one': 1,
          ':v': input.version,
          ':d': input.decision,
        },
        ReturnValues: 'ALL_NEW',
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      }),
    );
    return { outcome: 'claimed', item: out.Attributes as PlainItem };
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
    return { outcome: 'conflict', current: conditionFailedItem(err) };
  }
}

const PROPOSAL_RESULT_ATTRIBUTES: ReadonlySet<string> = new Set([
  'createdRecordId',
  'mergedInto',
  'createdPetId',
  'createdContactId',
  'skippedReason',
]);

/** Step 11.5: results and `confirmState = done`, on `confirmState = writing`. False when the claim is not held. */
export async function completeProposalForConfirm(input: {
  importId: string;
  sk: string;
  results: Record<string, unknown>;
}): Promise<boolean> {
  const set = setClause(input.results, 'a', PROPOSAL_RESULT_ATTRIBUTES);
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: { PK: keys.import(input.importId).PK, SK: input.sk },
        UpdateExpression: `SET ${[...set.parts, '#state = :done'].join(', ')}`,
        ConditionExpression: 'attribute_exists(PK) AND #state = :writing',
        ExpressionAttributeNames: { ...set.names, '#state': 'confirmState' },
        ExpressionAttributeValues: { ...set.values, ':done': 'done', ':writing': 'writing' },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/** Step 11.6: `RPROP#` puts (deterministic ids, overwrites are safe before `confirmed`), sequential BatchWrite. */
export const putReminderProposals = (items: readonly PlainItem[]): Promise<void> => batchPut(items);

export type FinishConfirmResult = { outcome: 'confirmed' } | { outcome: 'not_confirming' };

/**
 * Step 11.7: `TransactWriteItems` [Update META (`confirming` -> `confirmed`, `confirmedAt`, `confirmedBy`, `REMOVE
 * expiresAt, confirmProgress`, `ADD version 1`), Update <= 10 FILE# `SET expiresAt = confirmedAt + 30 d`] = <= 11 items.
 */
export async function finishConfirm(input: {
  sub: string;
  importId: string;
  fileIds: readonly string[];
  now: Date;
}): Promise<FinishConfirmResult> {
  if (input.fileIds.length > MAX_CONFIRM_FILES) throw new RangeError('too many files');
  const nowIso = input.now.toISOString();
  const expiresAt = epoch(input.now) + ttl.confirmedImportChildren;
  try {
    await transact([
      {
        Update: {
          TableName: mainTableName(),
          Key: keys.import(input.importId),
          UpdateExpression:
            'SET #status = :confirmed, #confirmedAt = :now, #confirmedBy = :sub, #lastProgressAt = :now, #job = :job ADD #version :one REMOVE #exp, #progress',
          ConditionExpression: '#status = :confirming AND #ownerId = :sub',
          ExpressionAttributeNames: {
            '#status': 'status',
            '#confirmedAt': 'confirmedAt',
            '#confirmedBy': 'confirmedBy',
            '#lastProgressAt': 'lastProgressAt',
            '#version': 'version',
            '#exp': 'expiresAt',
            '#progress': 'confirmProgress',
            '#ownerId': 'ownerId',
            '#job': 'originalsJob',
          },
          ExpressionAttributeValues: {
            ':confirmed': 'confirmed',
            ':confirming': 'confirming',
            // CR-007-02: the originals job is marked pending atomically with `confirmed` (a replay re-invokes it)
            ':job': { invokedAt: nowIso, status: 'pending' },
            ':now': nowIso,
            ':sub': input.sub,
            ':one': 1,
          },
        },
      },
      ...input.fileIds.map((fileId): TransactItem => ({
        Update: {
          TableName: mainTableName(),
          Key: keys.importFile(input.importId, fileId),
          UpdateExpression: 'SET #exp = :exp',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#exp': 'expiresAt' },
          ExpressionAttributeValues: { ':exp': expiresAt },
        },
      })),
    ]);
    return { outcome: 'confirmed' };
  } catch (err) {
    if (isTransactionCanceled(err) && failedCondition(cancellationReasons(err), 0)) {
      return { outcome: 'not_confirming' };
    }
    throw err;
  }
}

/**
 * CR-007-06: a unit failed for good (target pet archived or deleted, invalid data): the import leaves `confirming` for
 * `ready_for_review` so the owner can reassign the group or fix the proposal, then confirm again. Written proposals keep
 * `confirmState = done` (skipped on the next confirm); the claimed one keeps `writing` and is retried.
 */
export async function abortConfirm(input: {
  sub: string;
  importId: string;
  now: Date;
  /** The pre-confirm status (R-33): `ready_for_review` (default) or `partially_completed`. */
  restoreTo?: 'ready_for_review' | 'partially_completed';
  /** At least one unit is written (`confirmState = done`): discard and edits of written proposals are refused (R-33). */
  partial?: boolean;
}): Promise<boolean> {
  try {
    await getDocClient().send(
      new UpdateCommand({
        TableName: mainTableName(),
        Key: keys.import(input.importId),
        UpdateExpression:
          input.partial === true
            ? 'SET #status = :ready, #lastProgressAt = :now, #partial = :true ADD #version :one REMOVE #progress, #exp'
            : 'SET #status = :ready, #lastProgressAt = :now ADD #version :one REMOVE #progress',
        ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #status = :confirming',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#lastProgressAt': 'lastProgressAt',
          '#version': 'version',
          '#progress': 'confirmProgress',
          '#ownerId': 'ownerId',
          // CR-007-25 (ruling): a partly written import is never TTL-deleted, only confirm sets the confirmed expiry
          ...(input.partial === true && { '#partial': 'partialConfirm', '#exp': 'expiresAt' }),
        },
        ExpressionAttributeValues: {
          ':ready': input.restoreTo ?? 'ready_for_review',
          ':confirming': 'confirming',
          ':now': input.now.toISOString(),
          ':one': 1,
          ':sub': input.sub,
          ...(input.partial === true && { ':true': true }),
        },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

/** `originalsJob` (no `version` bump): `{ invokedAt, status }`. */
export async function setOriginalsJob(
  importId: string,
  status: 'pending' | 'done',
  now: Date,
): Promise<void> {
  await getDocClient().send(
    new UpdateCommand({
      TableName: mainTableName(),
      Key: keys.import(importId),
      UpdateExpression: 'SET #job = :job',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#job': 'originalsJob' },
      ExpressionAttributeValues: { ':job': { invokedAt: now.toISOString(), status } },
    }),
  );
}
