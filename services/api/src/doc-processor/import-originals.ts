// Originals branch of `doc-processor` (CL-27, plan D14, data-model 007 sections 2.2, 4.1 step 11 and 007-W)
// [US-046] [FR-134] [FR-117] [FR-120] [NFR-035]. Asynchronous `{ kind: 'import-originals', sub, importId }`, invoked by
// `api-imports` after the import is `confirmed`. For every kept uploaded file the 006 vault pipeline runs in process on
// the already scanned and sanitised `imports/<sub>/<importId>/<fileId>/original` (no copy to `uploads/`, no second scan):
// renditions under `vault/<sub>/<docId>/`, the `Document` (deterministic id, `origin.importId`, `attribute_not_exists`)
// committed with the 006 quota condition, the link pairs (with `page`) to the records created from the file, then the
// vault sources are linked, every uploaded file's `imports/` objects are deleted (keep or not) and
// `originalsJob.status = done`. Idempotent per file and as a whole: a replay finds the `Document` and the link pairs and
// writes nothing twice. A quota race rejects the document `quota_exceeded` (with its notification); the records stay.
// Logs carry ids, outcomes and counts only (CL-32): never a label, a title, a key, a URL or a file name.
import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import {
  PutCommand,
  TransactWriteCommand,
  type TransactWriteCommandInput,
} from '@aws-sdk/lib-dynamodb';
import { DocumentTitleSchema } from '@truffe-pet-health/shared/api/documents';
import type { DocType } from '@truffe-pet-health/shared/documents/doc-types';
import {
  DOCUMENT_LIMITS,
  DOCUMENT_RENDITIONS,
  DOCUMENT_TIMING,
  type DocumentStoredMime,
} from '@truffe-pet-health/shared/documents/limits';
import { ID_SCOPES, documentS3Keys, keys } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import sharp from 'sharp';
import {
  buildLinkItems,
  buildPendingDocument,
  buildPetDocumentLinkItem,
  countersUpdateItem,
  getDocumentItem,
  petIdsOf,
  type DocumentItem,
} from '../documents/repository.ts';
import {
  deleteObjects,
  deleteObjectsBestEffort,
  documentsBucket,
  documentsS3,
} from '../documents/storage.ts';
import {
  getImportDetail,
  importFileS3Keys,
  queryPageResults,
  queryProposals,
  setOriginalsJob,
} from '../imports/repository.ts';
import { writeNotification } from '../notifications/write.ts';
import { isConditionFailed, isTransactionCanceled } from '../pets/common.ts';
import { getAppLimits } from '../platform/app-config.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  cancellationReasons,
  type CancellationReason,
  hasRetryableCancellation,
  type PlainItem,
} from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { readOwnerContext } from '../platform/owner-context.ts';
import { DocFileError } from './errors.ts';
import { openPdf } from './pdf.ts';
import { sniffDocument } from './sniff.ts';
import { sanitiseImage, thumbnailOf } from './vault-image.ts';

export interface OriginalsRef {
  sub: string;
  importId: string;
}

export type OriginalsOutcome =
  /** The job ran to its end (every kept file handled, every uploaded file's `imports/` objects deleted). */
  | 'originals_done'
  /** `originalsJob` was already `done`: nothing is touched. */
  | 'originals_duplicate'
  /** Missing, expired, foreign or not `confirmed`: nothing is written. */
  | 'originals_gone';

export interface OriginalsDeps {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  random: () => number;
}
const defaultDeps = (): OriginalsDeps => ({
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: () => Math.random(),
});
let deps: OriginalsDeps = defaultDeps();
/** Tests only. */
export const setOriginalsDeps = (next: Partial<OriginalsDeps> = {}): void => {
  deps = { ...defaultDeps(), ...next };
};

const CLEAN_TAG = 'scan-status=clean';
const WEBP = 'image/webp';
const COMMIT_ATTEMPTS = 6;
const COMMIT_BACKOFF_BASE_MS = 50;
const COMMIT_BACKOFF_CAP_MS = 1000;
const LINK_ATTEMPTS = 2;
const MAX_PAGES_RENDERED = 20;

type TransactItems = NonNullable<TransactWriteCommandInput['TransactItems']>;

const s3 = (): Pick<S3Client, 'send'> => documentsS3();
const failed = (reason: CancellationReason | undefined): boolean =>
  reason?.code === 'ConditionalCheckFailed';

// ---------------------------------------------------------------------------
// Link targets: which records come from which file and page
// ---------------------------------------------------------------------------

interface LinkTarget {
  petId: string;
  recordId: string;
  /** Lowest page of the file that sourced the record (1-based). */
  page: number;
}

const asRecord = (v: unknown): PlainItem | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as PlainItem) : undefined;

/** The pet a proposal of a group wrote to: its assigned pet, the pet created for the group, the match, else the target. */
function petOfGroup(
  meta: PlainItem,
  proposals: readonly PlainItem[],
  groupId: unknown,
): string | undefined {
  const groups = Array.isArray(meta.groups) ? (meta.groups as PlainItem[]) : [];
  const group = groups.find((g) => g.groupId === groupId);
  const assignment = asRecord(group?.assignment);
  if (assignment?.kind === 'pet' && typeof assignment.petId === 'string') return assignment.petId;
  const created = proposals.find(
    (p) => p.groupId === groupId && typeof p.createdPetId === 'string',
  )?.createdPetId;
  if (typeof created === 'string') return created;
  if (typeof group?.matchedPetId === 'string') return group.matchedPetId;
  const target = asRecord(meta.target);
  return target?.kind === 'pet' && typeof target.petId === 'string' ? target.petId : undefined;
}

/** `fileId -> targets`: one entry per (record, file), the lowest page of the sources that came from that file. */
function linkTargetsByFile(
  meta: PlainItem,
  proposals: readonly PlainItem[],
): Map<string, LinkTarget[]> {
  const byFile = new Map<string, Map<string, LinkTarget>>();
  for (const proposal of proposals) {
    const recordId = [proposal.createdRecordId, proposal.mergedInto].find(
      (v): v is string => typeof v === 'string' && v !== '',
    );
    if (recordId === undefined) continue;
    const petId = petOfGroup(meta, proposals, proposal.groupId);
    if (petId === undefined) continue;
    const pagesByFile = new Map<string, number>();
    for (const field of Object.values(asRecord(proposal.fields) ?? {})) {
      const sources = asRecord(field)?.sources;
      if (!Array.isArray(sources)) continue;
      for (const source of sources as PlainItem[]) {
        if (typeof source.fileId !== 'string' || typeof source.page !== 'number') continue;
        const known = pagesByFile.get(source.fileId);
        if (known === undefined || source.page < known) pagesByFile.set(source.fileId, source.page);
      }
    }
    for (const [fileId, page] of pagesByFile) {
      const targets = byFile.get(fileId) ?? new Map<string, LinkTarget>();
      const existing = targets.get(recordId);
      if (existing === undefined || page < existing.page)
        targets.set(recordId, { petId, recordId, page });
      byFile.set(fileId, targets);
    }
  }
  return new Map([...byFile].map(([fileId, targets]) => [fileId, [...targets.values()]]));
}

// ---------------------------------------------------------------------------
// Document attributes
// ---------------------------------------------------------------------------

/** EU passport models -> `eu_passport`, then `vaccination_record`, `prescription`, else `other` (CL-27). */
function docTypeOfPages(pageResults: readonly PlainItem[], fileId: string): DocType {
  const types = new Set(
    pageResults.filter((p) => p.fileId === fileId && p.outcome === 'done').map((p) => p.docType),
  );
  if (types.has('eu_passport_legacy') || types.has('eu_passport_2026')) return 'eu_passport';
  if (types.has('vaccination_record')) return 'vaccination_record';
  if (types.has('prescription')) return 'prescription';
  return 'other';
}

/** The file label (sanitised by the document title schema) or "Imported document <n>". */
function titleOf(file: PlainItem, index: number): string {
  const parsed = DocumentTitleSchema.safeParse(
    typeof file.label === 'string' ? file.label.replace(/\p{C}/gu, ' ') : '',
  );
  return parsed.success ? parsed.data : `Imported document ${String(index + 1)}`;
}

// ---------------------------------------------------------------------------
// Rendering (006 vault pipeline on the sanitised original)
// ---------------------------------------------------------------------------

interface Rendered {
  mime: DocumentStoredMime;
  original: Buffer;
  pages: Buffer[];
  pageSizes: [number, number][];
  thumb: Buffer;
}

async function sizeOf(webp: Buffer): Promise<[number, number]> {
  const meta = await sharp(webp).metadata();
  return [meta.width ?? 0, meta.height ?? 0];
}

/** Wall-clock budget of `render()` (ADR-0020 gap G-1), as in `vault.ts` and `imports.ts`. */
export const RENDER_BUDGET_MS = 75_000;

/** Thrown when the render loop runs out of budget: the job stops cleanly (no file content in the log). */
class RenderBudgetError extends Error {
  constructor() {
    super('render_budget_exceeded');
    this.name = 'RenderBudgetError';
  }
}

async function render(bytes: Buffer): Promise<Rendered> {
  const startedMs = deps.now().getTime();
  const sniffed = await sniffDocument(bytes);
  if (sniffed.kind === 'pdf') {
    const pdf = await openPdf(bytes);
    const pages: Buffer[] = [];
    try {
      for (let n = 1; n <= Math.min(pdf.pageCount, MAX_PAGES_RENDERED); n += 1) {
        if (deps.now().getTime() - startedMs > RENDER_BUDGET_MS) throw new RenderBudgetError();
        pages.push(await pdf.renderPage(n, DOCUMENT_RENDITIONS.pdfPageMaxEdge));
      }
    } finally {
      await pdf.destroy().catch(() => undefined);
    }
    return {
      mime: 'application/pdf',
      original: bytes,
      pages,
      pageSizes: await Promise.all(pages.map(sizeOf)),
      thumb: await thumbnailOf(pages[0]!),
    };
  }
  const image = await sanitiseImage(bytes);
  return {
    mime: image.mime,
    original: image.original,
    pages: [image.page],
    pageSizes: [await sizeOf(image.page)],
    thumb: image.thumb,
  };
}

const putVault = (Key: string, Body: Buffer, ContentType: string): Promise<unknown> =>
  s3().send(
    new PutObjectCommand({ Bucket: documentsBucket(), Key, Body, ContentType, Tagging: CLEAN_TAG }),
  );

async function readOriginal(ref: OriginalsRef, fileId: string): Promise<Buffer | undefined> {
  try {
    const out = await s3().send(
      new GetObjectCommand({
        Bucket: documentsBucket(),
        Key: importFileS3Keys(ref.sub, ref.importId, fileId, 1)[1]!,
      }),
    );
    if (out.Body === undefined) return undefined;
    return Buffer.from(await out.Body.transformToByteArray());
  } catch (err) {
    if ((err as { name?: unknown }).name === 'NoSuchKey') return undefined;
    throw err;
  }
}

const vaultKeys = (sub: string, docId: string, pages: number): string[] => [
  documentS3Keys.original(sub, docId),
  documentS3Keys.thumb(sub, docId),
  ...Array.from({ length: pages }, (_, i) => documentS3Keys.page(sub, docId, i + 1)),
];

// ---------------------------------------------------------------------------
// Commit (006-G with a `Document` put)
// ---------------------------------------------------------------------------

const backoffMs = (attempt: number): number =>
  Math.min(COMMIT_BACKOFF_CAP_MS, COMMIT_BACKOFF_BASE_MS * 2 ** (attempt - 1)) *
  (0.5 + deps.random() / 2);

type CommitResult = { kind: 'committed' } | { kind: 'exists' } | { kind: 'quota' };

async function commitDocument(input: {
  sub: string;
  doc: DocumentItem;
  petIds: readonly string[];
  sizeBytes: number;
  quota: number;
}): Promise<CommitResult> {
  const { sub, doc, sizeBytes } = input;
  const table = mainTableName();
  let petIds = [...input.petIds];
  let quota = input.quota;
  let quotaRechecked = false;
  let conflicts = 0;
  for (;;) {
    const item = { ...doc, petIds };
    const items: TransactItems = [
      {
        Put: {
          TableName: table,
          Item: item,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      countersUpdateItem({ sub, bytes: sizeBytes, documents: 1, maxBefore: quota - sizeBytes }),
    ];
    for (const petId of petIds) {
      items.push(
        {
          ConditionCheck: {
            TableName: table,
            Key: keys.pet(petId),
            ConditionExpression:
              'attribute_exists(PK) AND #ownerId = :sub AND #status <> :deleting',
            ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
            ExpressionAttributeValues: { ':sub': sub, ':deleting': 'deleting' },
            ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
          },
        },
        { Put: { TableName: table, Item: buildPetDocumentLinkItem(item, petId) } },
      );
    }
    try {
      await getDocClient().send(new TransactWriteCommand({ TransactItems: items }));
      return { kind: 'committed' };
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      if (reasons.length === 0) throw err;
      if (hasRetryableCancellation(err)) {
        conflicts += 1;
        if (conflicts >= COMMIT_ATTEMPTS) throw err;
        await deps.sleep(backoffMs(conflicts));
        continue;
      }
      if (failed(reasons[0])) return { kind: 'exists' };
      const stillGood = petIds.filter((_, i) => !failed(reasons[2 + 2 * i]));
      if (stillGood.length !== petIds.length) {
        petIds = stillGood; // a pet deleted meanwhile: the document stays, without it
        continue;
      }
      if (failed(reasons[1])) {
        if (!quotaRechecked) {
          quotaRechecked = true;
          const fresh = (await getAppLimits({ fresh: true })).storageQuotaBytes;
          if (fresh > quota) {
            quota = fresh;
            if (sizeBytes <= quota) continue;
          }
        }
        return { kind: 'quota' };
      }
      throw err;
    }
  }
}

/** The `rejected` document of a quota race (006 `rejected` shape, 7-day TTL) and its notification (006-H). */
async function rejectForQuota(sub: string, base: DocumentItem, docId: string): Promise<void> {
  const now = deps.now();
  const rejectedAt = now.toISOString();
  const { expiresAt: _drop, ...rest } = base;
  void _drop;
  const rejected: DocumentItem = {
    ...rest,
    petIds: [],
    status: 'rejected',
    reason: 'quota_exceeded',
    rejectedAt,
    updatedAt: rejectedAt,
    expiresAt: Math.floor(now.getTime() / 1000) + DOCUMENT_TIMING.rejectedTtlSeconds,
  };
  try {
    await getDocClient().send(
      new PutCommand({
        TableName: mainTableName(),
        Item: rejected,
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  } catch (err) {
    if (!isConditionFailed(err)) throw err;
  }
  await writeNotification({
    sub,
    type: 'document_rejected',
    at: rejectedAt,
    dedupeKey: `document#${docId}#rejected`,
    titleKey: 'notifications.document.rejected',
    params: {
      docId,
      title: typeof base.title === 'string' ? base.title : '',
      reason: 'quota_exceeded',
    },
    link: `/app/documents/${docId}`,
    now,
  });
}

// ---------------------------------------------------------------------------
// Link pairs with `page` (006-L extended, one transaction per link)
// ---------------------------------------------------------------------------

type LinkResult = 'linked' | 'replay' | 'skipped';

async function linkWithPage(sub: string, docId: string, target: LinkTarget): Promise<LinkResult> {
  const { petId, recordId, page } = target;
  const table = mainTableName();
  for (let attempt = 1; ; attempt += 1) {
    const doc = await getDocumentItem(sub, docId, { now: deps.now() });
    if (doc?.status !== 'available') return 'skipped';
    const attached = petIdsOf(doc).includes(petId);
    const linkedAt = deps.now().toISOString();
    const [linkRec, linkDoc] = buildLinkItems({ sub, petId, recordId, docId, linkedAt });
    const items: TransactItems = [
      {
        ConditionCheck: {
          TableName: table,
          Key: keys.pet(petId),
          ConditionExpression: '#ownerId = :sub AND #status = :active',
          ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
          ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
        },
      },
      {
        Update: {
          TableName: table,
          Key: keys.healthRecord(petId, recordId),
          UpdateExpression: 'ADD #dlc :one',
          ConditionExpression:
            'attribute_exists(PK) AND #ownerId = :sub AND (attribute_not_exists(#dlc) OR #dlc < :max)',
          ExpressionAttributeNames: { '#dlc': 'docLinkCount', '#ownerId': 'ownerId' },
          ExpressionAttributeValues: {
            ':one': 1,
            ':sub': sub,
            ':max': DOCUMENT_LIMITS.maxLinksPerRecord,
          },
        },
      },
      {
        Update: {
          TableName: table,
          Key: keys.document(sub, docId),
          UpdateExpression: attached
            ? 'ADD #linkCount :one'
            : 'SET #petIds = list_append(#petIds, :petList), #updatedAt = :now ADD #linkCount :one, #version :one',
          ConditionExpression: attached
            ? 'attribute_exists(PK) AND #ownerId = :sub AND #status = :available AND (attribute_not_exists(#linkCount) OR #linkCount < :max) AND contains(#petIds, :petId)'
            : 'attribute_exists(PK) AND #ownerId = :sub AND #status = :available AND (attribute_not_exists(#linkCount) OR #linkCount < :max) AND NOT contains(#petIds, :petId) AND size(#petIds) < :maxPets',
          ExpressionAttributeNames: {
            '#linkCount': 'linkCount',
            '#petIds': 'petIds',
            '#ownerId': 'ownerId',
            '#status': 'status',
            ...(!attached && { '#updatedAt': 'updatedAt', '#version': 'version' }),
          },
          ExpressionAttributeValues: {
            ':one': 1,
            ':sub': sub,
            ':available': 'available',
            ':max': DOCUMENT_LIMITS.maxLinksPerDocument,
            ':petId': petId,
            ...(!attached && {
              ':petList': [petId],
              ':now': linkedAt,
              ':maxPets': DOCUMENT_LIMITS.maxPetsPerDocument,
            }),
          },
        },
      },
    ];
    if (!attached) {
      items.push({
        Put: {
          TableName: table,
          Item: buildPetDocumentLinkItem(doc, petId),
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      });
    }
    const linkIndex = items.length;
    items.push(
      {
        Put: {
          TableName: table,
          Item: { ...linkRec, page },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      {
        Put: {
          TableName: table,
          Item: { ...linkDoc, page },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    );
    try {
      await getDocClient().send(new TransactWriteCommand({ TransactItems: items }));
      return 'linked';
    } catch (err) {
      if (!isTransactionCanceled(err)) throw err;
      const reasons = cancellationReasons(err);
      if (reasons.length === 0) throw err;
      if (hasRetryableCancellation(err) && attempt < COMMIT_ATTEMPTS) {
        await deps.sleep(backoffMs(attempt));
        continue;
      }
      if (failed(reasons[linkIndex])) return 'replay'; // the pair exists already: counters were counted then
      if (failed(reasons[2]) && attempt < LINK_ATTEMPTS) continue; // the `petIds` branch moved: one re-read
      // Pet or record gone, or a link limit reached: the records stay saved without the link (CL-27).
      logger.warn('ImportLinkSkipped', { docId, recordId, petId });
      return 'skipped';
    }
  }
}

// ---------------------------------------------------------------------------
// Per file
// ---------------------------------------------------------------------------

interface FileJob {
  ref: OriginalsRef;
  file: PlainItem;
  index: number;
  docId: string;
  targets: readonly LinkTarget[];
  docType: DocType;
  fallbackPetIds: readonly string[];
  today: string;
}

/** Renders, stores and commits the vault document of one kept uploaded file. Returns whether it is `available`. */
async function createVaultDocument(job: FileJob): Promise<boolean> {
  const { ref, file, docId } = job;
  const fileId = String(file.SK).replace(/^FILE#/, '');
  const existing = await getDocumentItem(ref.sub, docId, { now: deps.now() });
  if (existing !== undefined) return existing.status === 'available'; // replay: never touch its files

  const bytes = await readOriginal(ref, fileId);
  if (bytes === undefined) {
    logger.warn('ImportOriginalMissing', { importId: ref.importId, fileId });
    return false;
  }
  let rendered: Rendered;
  try {
    rendered = await render(bytes);
  } catch (err) {
    if (err instanceof RenderBudgetError) {
      logger.warn('ImportOriginalUnreadable', {
        importId: ref.importId,
        fileId,
        reason: 'render_budget_exceeded',
      });
      return false;
    }
    if (!(err instanceof DocFileError)) throw err;
    logger.warn('ImportOriginalUnreadable', { importId: ref.importId, fileId, reason: err.code });
    return false;
  }
  const sizeBytes = rendered.original.length;
  const petIds = [...new Set([...job.targets.map((t) => t.petId), ...job.fallbackPetIds])].slice(
    0,
    DOCUMENT_LIMITS.maxPetsPerDocument,
  );
  const now = deps.now();
  const pending = buildPendingDocument({
    sub: ref.sub,
    docId,
    title: titleOf(file, job.index),
    docType: job.docType,
    petIds,
    declaredMime: rendered.mime,
    declaredSize: sizeBytes,
    createdLocalDate: job.today,
    now,
  });
  const { expiresAt: _drop, ...rest } = pending;
  void _drop;
  const pages = rendered.pages.length;
  const doc: DocumentItem = {
    ...rest,
    status: 'available',
    mime: rendered.mime,
    sizeBytes,
    pages,
    pageSizes: rendered.pageSizes,
    s3Key: documentS3Keys.original(ref.sub, docId),
    thumbKey: documentS3Keys.thumb(ref.sub, docId),
    origin: { importId: ref.importId },
  };

  // The commit condition lets a first file through when `storageBytesUsed` is absent: refuse in code (006 T002 F-02a).
  let quota = (await getAppLimits()).storageQuotaBytes;
  if (sizeBytes > quota) {
    quota = (await getAppLimits({ fresh: true })).storageQuotaBytes;
    if (sizeBytes > quota) {
      await rejectForQuota(ref.sub, doc, docId);
      logger.info('ImportOriginalRejected', {
        importId: ref.importId,
        fileId,
        reason: 'quota_exceeded',
      });
      return false;
    }
  }
  const written = vaultKeys(ref.sub, docId, pages);
  await Promise.all([
    putVault(written[0]!, rendered.original, rendered.mime),
    putVault(written[1]!, rendered.thumb, WEBP),
    ...rendered.pages.map((page, i) => putVault(written[i + 2]!, page, WEBP)),
  ]);
  const result = await commitDocument({ sub: ref.sub, doc, petIds, sizeBytes, quota });
  if (result.kind === 'committed') {
    logger.info('ImportOriginalStored', {
      importId: ref.importId,
      fileId,
      docId,
      pages,
      sizeBytes,
    });
    return true;
  }
  if (result.kind === 'exists') {
    // A concurrent attempt committed first (same deterministic files): keep its document and its objects.
    return (await getDocumentItem(ref.sub, docId, { now: deps.now() }))?.status === 'available';
  }
  // Quota race between the check and the commit: reject the document, drop the objects, keep the records.
  const ok = await deleteObjectsBestEffort(written, s3());
  if (!ok) logger.warn('ImportCleanupFailed', { importId: ref.importId, keys: written.length });
  await rejectForQuota(ref.sub, doc, docId);
  logger.info('ImportOriginalRejected', {
    importId: ref.importId,
    fileId,
    reason: 'quota_exceeded',
  });
  return false;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Runs the originals job of one confirmed import. Throws on any infrastructure error (Lambda's asynchronous retry,
 * then the `imports-failed` destination); every step is idempotent, so the retry converges.
 */
export async function processImportOriginals(ref: OriginalsRef): Promise<OriginalsOutcome> {
  const startedAt = Date.now();
  const now = deps.now();
  const detail = await getImportDetail(ref.sub, ref.importId, { consistent: true, now });
  if (detail?.meta.status !== 'confirmed') {
    logger.info('ImportOriginalsDone', { outcome: 'originals_gone', importId: ref.importId });
    return 'originals_gone';
  }
  const { meta, files } = detail;
  const job = asRecord(meta.originalsJob);
  if (job?.status === 'done') {
    logger.info('ImportOriginalsDone', { outcome: 'originals_duplicate', importId: ref.importId });
    return 'originals_duplicate';
  }

  const uploads = files.filter((f) => f.source === 'upload');
  let stored = 0;
  let linked = 0;
  const keep = meta.keepOriginals !== false;
  const hasVaultSources = files.some((f) => f.source === 'vault');
  if (keep || hasVaultSources) {
    const [proposals, pageResults, owner] = await Promise.all([
      queryProposals(ref.importId, { consistent: true, now }),
      keep ? queryPageResults(ref.importId, { consistent: true, now }) : Promise.resolve([]),
      keep ? readOwnerContext(ref.sub) : Promise.resolve({ timeZone: 'UTC', homeCountry: '' }),
    ]);
    const byFile = linkTargetsByFile(meta, proposals);
    const target = asRecord(meta.target);
    const fallbackPetIds =
      target?.kind === 'pet' && typeof target.petId === 'string' ? [target.petId] : [];
    const today = todayInZone(owner.timeZone, now);
    // Only "keep" creates vault documents from the uploaded files.
    const kept = keep
      ? uploads
          .filter((f) => f.status !== 'failed' && typeof f.sizeBytes === 'number')
          .sort((a, b) => Number(a.index ?? 0) - Number(b.index ?? 0))
      : [];
    for (const file of kept) {
      const fileId = String(file.SK).replace(/^FILE#/, '');
      const docId = idFromKey(ref.sub, ID_SCOPES.document, `imp-${ref.importId}-${fileId}`);
      const targets = byFile.get(fileId) ?? [];
      const available = await createVaultDocument({
        ref,
        file,
        index: Number(file.index ?? 0),
        docId,
        targets,
        docType: docTypeOfPages(pageResults, fileId),
        fallbackPetIds,
        today,
      });
      if (!available) continue;
      stored += 1;
      for (const t of targets) {
        if ((await linkWithPage(ref.sub, docId, t)) === 'linked') linked += 1;
      }
    }
    // Vault sources are linked in both cases (CL-06, CL-27): never copied, re-rendered or deleted; replays are idempotent.
    for (const file of files.filter((f) => f.source === 'vault' && typeof f.docId === 'string')) {
      const fileId = String(file.SK).replace(/^FILE#/, '');
      for (const t of byFile.get(fileId) ?? []) {
        if ((await linkWithPage(ref.sub, String(file.docId), t)) === 'linked') linked += 1;
      }
    }
  }

  // Every uploaded file's `imports/` objects go, kept or not (throws on an unfinished delete: the retry resumes it).
  const toDelete = uploads.flatMap((f) =>
    importFileS3Keys(
      ref.sub,
      ref.importId,
      String(f.SK).replace(/^FILE#/, ''),
      typeof f.pages === 'number' ? f.pages : undefined,
    ),
  );
  if (toDelete.length > 0) await deleteObjects(toDelete, s3());

  try {
    await setOriginalsJob(ref.importId, 'done', deps.now());
  } catch (err) {
    if (!isConditionFailed(err)) throw err; // META expired meanwhile: nothing left to mark
  }
  logger.info('ImportOriginalsDone', {
    outcome: 'originals_done',
    importId: ref.importId,
    keepOriginals: keep,
    stored,
    linked,
    durationMs: Date.now() - startedAt,
  });
  return 'originals_done';
}
