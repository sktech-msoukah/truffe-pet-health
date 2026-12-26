// Vault branch of `doc-processor` (plan D2, D3, D4, D6; data-model 006 sections 2.1, 2.7, 4 and 5 with the T002
// amendments) [US-042] [FR-114] [FR-119] [FR-120] [NFR-012] [NFR-021] [NFR-034]. Reacts to the `ScanCompleted` event of
// a document staging key `uploads/<sub>/docs/<docId>`: rejects infected or unreadable files, validates by content,
// sanitises, renders the pages, writes the vault objects (single `PutObject` each, tagged `scan-status=clean` in the
// same call: the scan gate denies an untagged vault put, so no multipart and no `lib-storage`), commits the document
// (006-G) and deletes the staging version permanently. Logs carry ids, outcomes, sizes, page counts and durations only
// (CL-21): never a title, a note, a file name, a key or a URL.
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { TransactWriteCommand, type TransactWriteCommandInput } from '@aws-sdk/lib-dynamodb';
import {
  DOCUMENT_MAX_PAGES,
  DOCUMENT_RENDITIONS,
  type DocumentStoredMime,
} from '@truffe-pet-health/shared/documents/limits';
import type { DocumentStoredReason } from '@truffe-pet-health/shared/documents/reasons';
import { ScanStatus } from '@truffe-pet-health/shared/events/scan-completed';
import { documentS3Keys, keys } from '@truffe-pet-health/shared/model/keys';
import sharp from 'sharp';
import {
  buildPetDocumentLinkItem,
  countersUpdateItem,
  getDocumentItem,
  petIdsOf,
  rejectDocument,
  startProcessing,
  type DocumentItem,
} from '../documents/repository.ts';
import { deleteObjectsBestEffort, documentsBucket, documentsS3 } from '../documents/storage.ts';
import { writeNotification } from '../notifications/write.ts';
import { isTransactionCanceled } from '../pets/common.ts';
import { getAppLimits } from '../platform/app-config.ts';
import { cancellationReasons, hasRetryableCancellation } from '../platform/ddb-errors.ts';
import { getDocClient, mainTableName } from '../platform/ddb.ts';
import { logger } from '../platform/logger.ts';
import { DocFileError } from './errors.ts';
import { openPdf } from './pdf.ts';
import { sniffDocument } from './sniff.ts';
import { sanitiseImage, thumbnailOf } from './vault-image.ts';

export interface DocumentRef {
  sub: string;
  docId: string;
}

export type VaultOutcome =
  | 'available'
  | 'infected'
  | 'scan_error'
  | 'unsupported_format'
  | 'empty_file'
  | 'corrupted'
  | 'password_protected'
  | 'too_many_pages'
  | 'image_too_large'
  | 'quota_exceeded'
  | 'pet_unavailable'
  | 'gone'
  | 'duplicate';

/** A fresh `processing` item belongs to another running attempt: Lambda's async retry tries again later. */
export class DocumentInProgressError extends Error {
  constructor() {
    super('document is being processed by another attempt');
    this.name = 'DocumentInProgressError';
  }
}

export interface VaultDeps {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Source of the retry jitter in [0, 1). */
  random: () => number;
}
const defaultDeps = (): VaultDeps => ({
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: () => Math.random(),
});
let deps: VaultDeps = defaultDeps();
/** Tests only. */
export const setVaultDeps = (next: Partial<VaultDeps>): void => {
  deps = { ...defaultDeps(), ...next };
};

/** Commit attempts on `TransactionConflict` (data-model section 4, T002): up to 10 commits of one upload share `COUNTERS`. */
export const COMMIT_ATTEMPTS = 6;
const COMMIT_BACKOFF_BASE_MS = 50;
const COMMIT_BACKOFF_CAP_MS = 1000;

const CLEAN_TAG = 'scan-status=clean';
const WEBP = 'image/webp';

type TransactItems = NonNullable<TransactWriteCommandInput['TransactItems']>;

// ---------------------------------------------------------------------------
// S3
// ---------------------------------------------------------------------------

const s3 = (): Pick<S3Client, 'send'> => documentsS3();

/** One single `PutObject`, tagged clean in the same request (iam-precheck: no multipart, no separate tagging call). */
const putVault = (Key: string, Body: Buffer, ContentType: string): Promise<unknown> =>
  s3().send(
    new PutObjectCommand({
      Bucket: documentsBucket(),
      Key,
      Body,
      ContentType,
      Tagging: CLEAN_TAG,
    }),
  );

/** Permanent delete of the scanned staging version (without a version id when the event carried none). */
const deleteStaging = (ref: DocumentRef, versionId?: string): Promise<unknown> =>
  s3().send(
    new DeleteObjectCommand({
      Bucket: documentsBucket(),
      Key: documentS3Keys.staging(ref.sub, ref.docId),
      ...(versionId !== undefined && { VersionId: versionId }),
    }),
  );

async function readStaging(ref: DocumentRef, versionId?: string): Promise<Buffer> {
  const out = await s3().send(
    new GetObjectCommand({
      Bucket: documentsBucket(),
      Key: documentS3Keys.staging(ref.sub, ref.docId),
      ...(versionId !== undefined && { VersionId: versionId }),
    }),
  );
  if (out.Body === undefined) throw new Error('empty S3 body');
  return Buffer.from(await out.Body.transformToByteArray());
}

/** Every vault key a document can own (original, thumbnail, up to 20 page renditions). */
const vaultKeysOf = (ref: DocumentRef, pages: number = DOCUMENT_MAX_PAGES): string[] => [
  documentS3Keys.original(ref.sub, ref.docId),
  documentS3Keys.thumb(ref.sub, ref.docId),
  ...Array.from({ length: pages }, (_, i) => documentS3Keys.page(ref.sub, ref.docId, i + 1)),
];

/** Best effort: a failed delete is logged with the count only and left to the user delete or the account purge. */
async function deleteVaultQuietly(
  ref: DocumentRef,
  keysToDelete: readonly string[],
): Promise<void> {
  const ok = await deleteObjectsBestEffort(keysToDelete, s3());
  if (!ok) logger.warn('DocumentCleanupFailed', { docId: ref.docId, keys: keysToDelete.length });
}

// ---------------------------------------------------------------------------
// Rejection and notification (006-H, F-12)
// ---------------------------------------------------------------------------

async function notifyRejected(ref: DocumentRef, doc: DocumentItem, reason: string): Promise<void> {
  const rejectedAt = doc.rejectedAt;
  if (typeof rejectedAt !== 'string') return; // legacy item without the persisted instant: nothing to key on
  await writeNotification({
    sub: ref.sub,
    type: 'document_rejected',
    at: rejectedAt,
    dedupeKey: `document#${ref.docId}#rejected`,
    titleKey: 'notifications.document.rejected',
    params: { docId: ref.docId, title: typeof doc.title === 'string' ? doc.title : '', reason },
    link: `/app/documents/${ref.docId}`,
    now: deps.now(),
  });
}

/**
 * 006-H then the idempotent notification. A `not_rejected` result that finds the document already `rejected` (a taken-over
 * attempt or a crash between the two writes) re-issues the same notification (same `rejectedAt`, same id).
 */
async function rejectAndNotify(
  ref: DocumentRef,
  reason: DocumentStoredReason,
  now: Date,
): Promise<void> {
  const result = await rejectDocument(ref.sub, ref.docId, reason, now);
  if (result.outcome === 'rejected') {
    await notifyRejected(ref, result.item, reason);
    return;
  }
  const current = result.current;
  if (current?.status === 'rejected') {
    await notifyRejected(
      ref,
      current,
      typeof current.reason === 'string' ? current.reason : reason,
    );
  }
  // available, deleting or missing: the document moved on, nothing to reject
}

// ---------------------------------------------------------------------------
// Rendering (pure pipeline of T009)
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

/** @throws DocFileError for every user-fixable problem; other errors are infrastructure faults (async retry). */
async function render(bytes: Buffer): Promise<Rendered> {
  const sniffed = await sniffDocument(bytes);
  try {
    if (sniffed.kind === 'pdf') {
      const pdf = await openPdf(bytes);
      const pages: Buffer[] = [];
      try {
        for (let n = 1; n <= pdf.pageCount; n += 1) {
          pages.push(await pdf.renderPage(n, DOCUMENT_RENDITIONS.pdfPageMaxEdge));
        }
      } finally {
        await pdf.destroy().catch(() => undefined);
      }
      const thumb = await thumbnailOf(pages[0]!);
      const pageSizes = await Promise.all(pages.map(sizeOf));
      return { mime: 'application/pdf', original: bytes, pages, pageSizes, thumb };
    }
    const image = await sanitiseImage(bytes);
    return {
      mime: image.mime,
      original: image.original,
      pages: [image.page],
      pageSizes: [await sizeOf(image.page)],
      thumb: image.thumb,
    };
  } catch (err) {
    if (err instanceof DocFileError) throw err;
    if ((err as { name?: string }).name === 'RangeError') throw new DocFileError('corrupted');
    // sharp failures on a rendition of an accepted file: the file is the problem
    if (err instanceof Error && /sharp|Input|VipsJpeg|webp|image/i.test(err.message)) {
      throw new DocFileError('corrupted');
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Commit (006-G)
// ---------------------------------------------------------------------------

interface CommitInput {
  ref: DocumentRef;
  item: DocumentItem;
  rendered: Rendered;
  sizeBytes: number;
  quota: number;
  versionId: string | undefined;
  now: Date;
}

type CommitResult =
  { kind: 'committed' } | { kind: 'doc_changed' } | { kind: 'quota' } | { kind: 'no_pets' };

function commitItems(
  input: CommitInput,
  petIds: readonly string[],
  dropped: boolean,
): TransactItems {
  const { ref, item, rendered, sizeBytes } = input;
  const table = mainTableName();
  const s3Key = documentS3Keys.original(ref.sub, ref.docId);
  const thumbKey = documentS3Keys.thumb(ref.sub, ref.docId);
  const nowIso = input.now.toISOString();
  const pages = rendered.pages.length;
  const available = { ...item, mime: rendered.mime, pages, thumbKey };
  const items: TransactItems = [
    {
      Update: {
        TableName: table,
        Key: keys.document(ref.sub, ref.docId),
        UpdateExpression:
          'SET #status = :available, #mime = :mime, #sizeBytes = :size, #pages = :pages, ' +
          '#pageSizes = :pageSizes, #s3Key = :s3Key, #thumbKey = :thumbKey, #updatedAt = :now' +
          (input.versionId === undefined ? '' : ', #stagingVersionId = :stagingVersionId') +
          (dropped ? ', #petIds = :remaining' : '') +
          ' REMOVE #expiresAt ADD #version :one',
        ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #status = :processing',
        ExpressionAttributeNames: {
          '#status': 'status',
          '#mime': 'mime',
          '#sizeBytes': 'sizeBytes',
          '#pages': 'pages',
          '#pageSizes': 'pageSizes',
          '#s3Key': 's3Key',
          '#thumbKey': 'thumbKey',
          '#updatedAt': 'updatedAt',
          '#expiresAt': 'expiresAt',
          '#version': 'version',
          '#ownerId': 'ownerId',
          ...(input.versionId === undefined ? {} : { '#stagingVersionId': 'stagingVersionId' }),
          ...(dropped ? { '#petIds': 'petIds' } : {}),
        },
        ExpressionAttributeValues: {
          ':available': 'available',
          ':processing': 'processing',
          ':mime': rendered.mime,
          ':size': sizeBytes,
          ':pages': pages,
          ':pageSizes': rendered.pageSizes,
          ':s3Key': s3Key,
          ':thumbKey': thumbKey,
          ':now': nowIso,
          ':one': 1,
          ':sub': ref.sub,
          ...(input.versionId === undefined ? {} : { ':stagingVersionId': input.versionId }),
          ...(dropped ? { ':remaining': [...petIds] } : {}),
        },
        ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
      },
    },
    countersUpdateItem({
      sub: ref.sub,
      bytes: sizeBytes,
      documents: 1,
      maxBefore: input.quota - sizeBytes,
    }),
  ];
  for (const petId of petIds) {
    items.push(
      {
        ConditionCheck: {
          TableName: table,
          Key: keys.pet(petId),
          ConditionExpression: 'attribute_exists(PK) AND #ownerId = :sub AND #status <> :deleting',
          ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
          ExpressionAttributeValues: { ':sub': ref.sub, ':deleting': 'deleting' },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        },
      },
      { Put: { TableName: table, Item: buildPetDocumentLinkItem(available, petId) } },
    );
  }
  return items;
}

const backoffMs = (attempt: number): number =>
  Math.min(COMMIT_BACKOFF_CAP_MS, COMMIT_BACKOFF_BASE_MS * 2 ** (attempt - 1)) *
  (0.5 + deps.random() / 2);

/**
 * 006-G. A conflict is retried (6 attempts, jittered, 50 ms base, 1 s cap) then rethrown (the async retry takes the
 * document over after 5 minutes). Failed pet checks drop those pets and retry (`petIds` is rewritten); a quota failure
 * re-reads `CONFIG#app` uncached once and retries when the quota was raised; a failed document condition is reported.
 */
async function commit(input: CommitInput): Promise<CommitResult> {
  let petIds = petIdsOf(input.item);
  const hadPets = petIds.length > 0;
  let dropped = false;
  let quota = input.quota;
  let quotaRechecked = false;
  let conflicts = 0;
  for (;;) {
    try {
      await getDocClient().send(
        new TransactWriteCommand({
          TransactItems: commitItems({ ...input, quota }, petIds, dropped),
        }),
      );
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
      const failed = (index: number): boolean => reasons[index]?.code === 'ConditionalCheckFailed';
      if (failed(0)) return { kind: 'doc_changed' };
      const stillGood = petIds.filter((_, i) => !failed(2 + 2 * i));
      if (stillGood.length !== petIds.length) {
        petIds = stillGood;
        dropped = true;
        if (petIds.length === 0 && hadPets) return { kind: 'no_pets' };
        continue;
      }
      if (failed(1)) {
        if (!quotaRechecked) {
          quotaRechecked = true;
          const fresh = (await getAppLimits({ fresh: true })).storageQuotaBytes;
          if (fresh > quota) {
            quota = fresh;
            if (input.sizeBytes <= quota) continue;
          }
        }
        return { kind: 'quota' };
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function logOutcome(
  outcome: VaultOutcome,
  startedAt: number,
  ref: DocumentRef,
  extra: { pages?: number; sizeBytes?: number } = {},
): void {
  logger.info('DocumentProcessed', {
    outcome,
    docId: ref.docId,
    ...(extra.pages !== undefined && { pages: extra.pages }),
    ...(extra.sizeBytes !== undefined && { sizeBytes: extra.sizeBytes }),
    durationMs: Date.now() - startedAt,
  });
}

/**
 * Handles the scan verdict of one document staging object. Throws `DocumentInProgressError` when another attempt is
 * running and any infrastructure error (Lambda's async retry, then the `pets-failed` queue).
 */
export async function processDocumentScanned(
  ref: DocumentRef,
  scanStatus: ScanStatus,
  versionId?: string,
): Promise<VaultOutcome> {
  if (versionId === undefined) logger.warn('DocumentStagingVersionMissing', { docId: ref.docId });
  const startedAt = Date.now();
  const now = deps.now();

  /** Missing, expired or `deleting`: write nothing, remove the staging version and any leftover vault object. */
  const gone = async (): Promise<VaultOutcome> => {
    await deleteStaging(ref, versionId);
    await deleteVaultQuietly(ref, vaultKeysOf(ref));
    logOutcome('gone', startedAt, ref);
    return 'gone';
  };
  /** Another attempt finished the document: only the staging version goes, never a vault object. */
  const duplicate = async (): Promise<VaultOutcome> => {
    await deleteStaging(ref, versionId);
    logOutcome('duplicate', startedAt, ref);
    return 'duplicate';
  };

  const existing = await getDocumentItem(ref.sub, ref.docId, { now });
  if (existing === undefined || existing.status === 'deleting') return gone();

  const start = await startProcessing(ref.sub, ref.docId, now);
  if (start.outcome === 'not_started') {
    const current = start.current;
    if (current === undefined || current.status === 'deleting') return gone();
    if (current.status === 'processing') throw new DocumentInProgressError();
    if (current.status === 'rejected') {
      await notifyRejected(
        ref,
        current,
        typeof current.reason === 'string' ? current.reason : 'unknown',
      );
    }
    return duplicate(); // available (never touch its files) or rejected
  }
  const item = start.item;

  /** Removes the staging version, rejects, notifies. `written` are vault keys of this attempt to remove first. */
  const rejectWith = async (
    reason: DocumentStoredReason,
    written: readonly string[] = [],
  ): Promise<VaultOutcome> => {
    if (written.length > 0) {
      // Re-read before any clean-up: a duplicate event may have committed the same deterministic keys.
      const current = await getDocumentItem(ref.sub, ref.docId, { now });
      if (current?.status === 'available') return duplicate();
      await deleteVaultQuietly(ref, written);
    }
    await deleteStaging(ref, versionId);
    await rejectAndNotify(ref, reason, now);
    logOutcome(reason, startedAt, ref);
    return reason;
  };

  if (scanStatus !== ScanStatus.CLEAN) {
    return rejectWith(scanStatus === ScanStatus.INFECTED ? 'infected' : 'scan_error');
  }

  const input = await readStaging(ref, versionId);
  let rendered: Rendered;
  try {
    rendered = await render(input);
  } catch (err) {
    if (!(err instanceof DocFileError)) throw err;
    return rejectWith(err.code);
  }
  const sizeBytes = rendered.original.length;

  // The commit condition lets a first file through when `storageBytesUsed` is absent: refuse in code (T002 F-02a).
  let quota = (await getAppLimits()).storageQuotaBytes;
  if (sizeBytes > quota) {
    quota = (await getAppLimits({ fresh: true })).storageQuotaBytes;
    if (sizeBytes > quota) return rejectWith('quota_exceeded');
  }

  const pageCount = rendered.pages.length;
  const written = vaultKeysOf(ref, pageCount);
  await Promise.all([
    putVault(documentS3Keys.original(ref.sub, ref.docId), rendered.original, rendered.mime),
    putVault(documentS3Keys.thumb(ref.sub, ref.docId), rendered.thumb, WEBP),
    ...rendered.pages.map((page, i) =>
      putVault(documentS3Keys.page(ref.sub, ref.docId, i + 1), page, WEBP),
    ),
  ]);

  const result = await commit({ ref, item, rendered, sizeBytes, quota, versionId, now });
  switch (result.kind) {
    case 'committed':
      await deleteStaging(ref, versionId);
      logOutcome('available', startedAt, ref, { pages: pageCount, sizeBytes });
      return 'available';
    case 'quota':
      return rejectWith('quota_exceeded', written);
    case 'no_pets':
      return rejectWith('pet_unavailable', written);
    case 'doc_changed': {
      // Re-read before any clean-up (T002 F-02d): `available` means a duplicate delivery committed first.
      const current = await getDocumentItem(ref.sub, ref.docId, { now });
      if (current?.status === 'available') return duplicate();
      await deleteVaultQuietly(ref, written);
      if (current?.status === 'rejected') {
        await notifyRejected(
          ref,
          current,
          typeof current.reason === 'string' ? current.reason : 'unknown',
        );
        return duplicate();
      }
      if (current?.status === 'processing') throw new DocumentInProgressError();
      await deleteStaging(ref, versionId);
      logOutcome('gone', startedAt, ref);
      return 'gone';
    }
  }
}
