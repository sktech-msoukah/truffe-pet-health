// Imports branch of `doc-processor` (CL-05; data-model 007 sections 2.2, 4.1 and 4.2 with the T002 amendments)
// [US-044] [US-046] [FR-123] [FR-126] [FR-133] [NFR-012] [NFR-021] [NFR-034]. Reacts to the `ScanCompleted` event of an
// import staging key `uploads/<sub>/imports/<importId>/<fileId>`: non-clean verdicts fail the file without ever reading
// the object, clean ones are validated by content (`sniff.ts`), sanitised (`vault-image.ts`) or rendered (`pdf.ts`, 20
// pages), written as `imports/<sub>/<importId>/<fileId>/{original,pages/<n>.webp}` (single tagged `PutObject`s, WebP
// q85 at 1,568 px) and committed by the fenced FILE# + META transaction (`completeFilePreparation`). The staging version
// is then deleted permanently and the worker trigger runs. Same attempt fencing as 006 D25: the claim stores the staging
// `VersionId` and the commit is fenced on it. Logs carry ids, outcomes, counts and durations only (CL-32): never a label,
// a key, a URL or the scan signature.
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import {
  scanRejectionKind,
  type ScanRejectionKind,
  type ScanStatus,
} from '@truffe-pet-health/shared/events/scan-completed';
import { IMPORT_LIMITS } from '@truffe-pet-health/shared/imports/limits';
import { s3Keys } from '@truffe-pet-health/shared/model/keys';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { deleteObjectsBestEffort, documentsBucket, documentsS3 } from '../documents/storage.ts';
import {
  claimFileForPreparation,
  completeFilePreparation,
  getImportFile,
  getImportMetaAny,
} from '../imports/repository.ts';
import { triggerIfReady } from '../imports/trigger.ts';
import { logger } from '../platform/logger.ts';
import { DocFileError, type DocFileErrorCode } from './errors.ts';
import { openPdf } from './pdf.ts';
import { sniffDocument } from './sniff.ts';
import { sanitiseImage } from './vault-image.ts';

export interface ImportFileRef {
  sub: string;
  importId: string;
  fileId: string;
}

export type ImportFileReason = DocFileErrorCode | 'malware_detected' | 'scan_failed';

export type ImportFileOutcome =
  | 'prepared'
  | ImportFileReason
  /** The import is discarded, expired or the file is unknown: staging and outputs removed, nothing written. */
  | 'gone'
  /** Another attempt (or an earlier delivery of this event) already decided the file. */
  | 'duplicate';

/** A fresh `checking` file belongs to another running attempt: Lambda's async retry tries again later. */
export class ImportFileInProgressError extends Error {
  constructor() {
    super('import file is being prepared by another attempt');
    this.name = 'ImportFileInProgressError';
  }
}

export interface ImportsDeps {
  now: () => Date;
}
const defaultDeps = (): ImportsDeps => ({ now: () => new Date() });
let deps: ImportsDeps = defaultDeps();
/** Tests only. */
export const setImportsDeps = (next: Partial<ImportsDeps> = {}): void => {
  deps = { ...defaultDeps(), ...next };
};

export const DOC_PROCESSOR_BRANCHES_MARKER = 'doc-processor.branches-registered';

/**
 * The branches are plain imports. The function exists so that `check-bundles` can assert the marker: the bundles are
 * `sideEffects: false`, so a bare side-effect import must never be relied on. Idempotent.
 */
export const registerDocProcessorBranches = (): string => DOC_PROCESSOR_BRANCHES_MARKER;

/** R-17 / D26: encrypted PDF -> `password_protected`; other encrypted files -> `unsupported_format`. */
const REASON_BY_KIND = {
  encrypted_pdf: 'password_protected',
  encrypted_other: 'unsupported_format',
  infected: 'malware_detected',
  error: 'scan_failed',
} as const satisfies Record<ScanRejectionKind, ImportFileReason>;

/** Wall-clock budget of rendering (006 security review M-2), checked before each page. */
export const IMPORT_RENDER_BUDGET_MS = 75_000;
const BUDGET_MESSAGE = 'render_budget_exceeded';
const CLEAN_TAG = 'scan-status=clean';
const WEBP = 'image/webp';
/** Version id used in the fence when the event carried none (the delete then has no `VersionId`). */
const NO_VERSION = 'none';

const s3 = (): Pick<S3Client, 'send'> => documentsS3();

const putClean = (Key: string, Body: Buffer, ContentType: string): Promise<unknown> =>
  s3().send(
    new PutObjectCommand({ Bucket: documentsBucket(), Key, Body, ContentType, Tagging: CLEAN_TAG }),
  );

async function readStaging(ref: ImportFileRef, versionId?: string): Promise<Buffer> {
  const out = await s3().send(
    new GetObjectCommand({
      Bucket: documentsBucket(),
      Key: s3Keys.importStaging(ref.sub, ref.importId, ref.fileId),
      ...(versionId !== undefined && { VersionId: versionId }),
    }),
  );
  if (out.Body === undefined) throw new Error('empty S3 body');
  return Buffer.from(await out.Body.transformToByteArray());
}

const deleteStaging = (ref: ImportFileRef, versionId?: string): Promise<unknown> =>
  s3().send(
    new DeleteObjectCommand({
      Bucket: documentsBucket(),
      Key: s3Keys.importStaging(ref.sub, ref.importId, ref.fileId),
      ...(versionId !== undefined && { VersionId: versionId }),
    }),
  );

async function deleteOutputsQuietly(
  keysToDelete: readonly string[],
  importId: string,
): Promise<void> {
  if (keysToDelete.length === 0) return;
  const ok = await deleteObjectsBestEffort(keysToDelete, s3());
  if (!ok) logger.warn('ImportCleanupFailed', { importId, keys: keysToDelete.length });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

interface Rendered {
  originalMime: string;
  original: Buffer;
  pages: Buffer[];
  pageSizes: [number, number][];
}

async function sizeOf(webp: Buffer): Promise<[number, number]> {
  const meta = await sharp(webp).metadata();
  return [meta.width ?? 0, meta.height ?? 0];
}

/** One page rendition: longest edge 1,568 px (never enlarged), WebP q85, no metadata (sharp drops it by default). */
const pageRendition = (image: Buffer): Promise<Buffer> =>
  sharp(image)
    .resize({
      width: IMPORT_LIMITS.pageMaxEdge,
      height: IMPORT_LIMITS.pageMaxEdge,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: IMPORT_LIMITS.pageWebpQuality })
    .toBuffer();

/**
 * @throws DocFileError for every user-fixable problem (unreadable, encrypted, > 20 pages, > 50 MP). Memory pressure and
 * our own encoding failures propagate untouched for the async retry.
 */
async function render(bytes: Buffer): Promise<Rendered> {
  const startedMs = deps.now().getTime();
  const overBudget = (): boolean => deps.now().getTime() - startedMs > IMPORT_RENDER_BUDGET_MS;
  const sniffed = await sniffDocument(bytes);
  if (sniffed.kind === 'pdf') {
    const pdf = await openPdf(bytes);
    const pages: Buffer[] = [];
    try {
      for (let n = 1; n <= pdf.pageCount; n += 1) {
        if (overBudget()) throw new DocFileError('corrupted', BUDGET_MESSAGE);
        pages.push(await pdf.renderPage(n, IMPORT_LIMITS.pageMaxEdge));
      }
    } finally {
      await pdf.destroy().catch(() => undefined);
    }
    return {
      originalMime: 'application/pdf',
      original: bytes,
      pages,
      pageSizes: await Promise.all(pages.map(sizeOf)),
    };
  }
  const image = await sanitiseImage(bytes);
  const page = await pageRendition(image.original);
  return {
    originalMime: image.mime,
    original: image.original,
    pages: [page],
    pageSizes: [await sizeOf(page)],
  };
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function logOutcome(
  outcome: ImportFileOutcome,
  startedAt: number,
  ref: ImportFileRef,
  extra: { pages?: number; sizeBytes?: number } = {},
): void {
  logger.info('ImportFilePrepared', {
    outcome,
    importId: ref.importId,
    fileId: ref.fileId,
    ...(extra.pages !== undefined && { pages: extra.pages }),
    ...(extra.sizeBytes !== undefined && { sizeBytes: extra.sizeBytes }),
    durationMs: Date.now() - startedAt,
  });
}

/**
 * Handles the scan verdict of one import staging object. Throws `ImportFileInProgressError` when another attempt is
 * running and any infrastructure error (Lambda's async retry, then the `imports-failed` destination).
 */
export async function processImportScanned(
  ref: ImportFileRef,
  scanStatus: ScanStatus,
  versionId?: string,
  signature?: string,
): Promise<ImportFileOutcome> {
  if (versionId === undefined)
    logger.warn('ImportStagingVersionMissing', { importId: ref.importId });
  const startedAt = Date.now();
  const now = deps.now();
  const fence = versionId ?? NO_VERSION;
  const originalKey = s3Keys.importOriginal(ref.sub, ref.importId, ref.fileId);

  /** Discarded, expired, foreign or unknown: write nothing, remove staging and what this attempt wrote. */
  const gone = async (written: readonly string[] = []): Promise<ImportFileOutcome> => {
    await deleteStaging(ref, versionId);
    await deleteOutputsQuietly([...new Set([originalKey, ...written])], ref.importId);
    logOutcome('gone', startedAt, ref);
    return 'gone';
  };
  /** Another attempt decided the file: only the staging version goes, never an output. The trigger is idempotent. */
  const duplicate = async (): Promise<ImportFileOutcome> => {
    await deleteStaging(ref, versionId);
    await triggerIfReady(ref.importId, deps.now());
    logOutcome('duplicate', startedAt, ref);
    return 'duplicate';
  };
  const afterFenceLoss = async (
    current: Record<string, unknown> | undefined,
  ): Promise<ImportFileOutcome> => {
    if (current === undefined) return gone();
    if (current.status === 'checking') throw new ImportFileInProgressError();
    return duplicate();
  };

  const meta = await getImportMetaAny(ref.importId, { consistent: true, now });
  const file = await getImportFile(ref.importId, ref.fileId, { consistent: true, now });
  if (
    meta?.ownerId !== ref.sub ||
    (meta.status !== 'draft' && meta.status !== 'queued') ||
    file?.source !== 'upload'
  ) {
    return gone();
  }

  const claim = await claimFileForPreparation({
    importId: ref.importId,
    fileId: ref.fileId,
    stagingVersionId: fence,
    now,
  });
  if (claim.outcome === 'not_claimed') return afterFenceLoss(claim.current);

  /** Fenced FILE# + META commit; the trigger follows a committed preparation. */
  const commit = async (
    attributes: Record<string, unknown>,
    pageCount: number,
    written: readonly string[],
  ): Promise<'prepared' | ImportFileOutcome> => {
    const result = await completeFilePreparation({
      sub: ref.sub,
      importId: ref.importId,
      fileId: ref.fileId,
      stagingVersionId: fence,
      attributes,
      pageCount,
    });
    if (result.outcome === 'gone') return gone(written);
    if (result.outcome === 'fenced') return afterFenceLoss(result.current);
    await deleteStaging(ref, versionId);
    await triggerIfReady(ref.importId, deps.now());
    return 'prepared';
  };
  const failWith = async (reason: ImportFileReason): Promise<ImportFileOutcome> => {
    const outcome = await commit({ status: 'failed', reason }, 0, []);
    if (outcome === 'prepared') {
      logOutcome(reason, startedAt, ref);
      return reason;
    }
    return outcome;
  };

  const kind = scanRejectionKind(scanStatus, signature);
  if (kind !== undefined) return failWith(REASON_BY_KIND[kind]); // the object is never read

  const input = await readStaging(ref, versionId);
  let rendered: Rendered;
  try {
    rendered = await render(input);
  } catch (err) {
    if (!(err instanceof DocFileError)) throw err;
    if (err.message === BUDGET_MESSAGE)
      logger.warn('ImportRenderBudgetExceeded', { importId: ref.importId });
    return failWith(err.code);
  }

  const pageCount = rendered.pages.length;
  const written = [
    originalKey,
    ...rendered.pages.map((_, i) => s3Keys.importPage(ref.sub, ref.importId, ref.fileId, i + 1)),
  ];
  await Promise.all([
    putClean(originalKey, rendered.original, rendered.originalMime),
    ...rendered.pages.map((page, i) => putClean(written[i + 1]!, page, WEBP)),
  ]);

  const sizeBytes = rendered.original.length;
  const outcome = await commit(
    {
      status: 'queued',
      mime: rendered.originalMime,
      sizeBytes,
      sourceSha256: createHash('sha256').update(input).digest('hex'),
      pages: pageCount,
      pageSizes: rendered.pageSizes,
      preparedAt: now.toISOString(),
    },
    pageCount,
    written,
  );
  if (outcome === 'prepared') {
    logOutcome('prepared', startedAt, ref, { pages: pageCount, sizeBytes });
  }
  return outcome;
}
