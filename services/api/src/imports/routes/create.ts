// `POST /v1/imports` (007, CL-02, CL-04, CL-06, CL-30) [US-044] [FR-123] [FR-124] [FR-125] [FR-126] [NFR-010] [NFR-011].
// Order: replay check (the same `Idempotency-Key` gives the same import, answered before any DISC-2, rate or quota
// decision, 006 MINOR-3) -> DISC-2 (409 `ACKNOWLEDGEMENT_REQUIRED`) -> rate limits (`admit`) -> the vault documents
// (owned and `available`, counted in the 30 pages) -> the target pet (`loadOwnedPet`, uncached, active) -> the monthly
// counter fast refusal -> ONE transaction [META `draft` + <= 10 FILE#] -> one presigned POST per uploaded file.
// Logs: ids and counts only, never labels, keys or URLs (CL-32).
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import {
  ImportCreateSchema,
  type ImportCreate,
  type ImportCreateResponse,
  type ImportPresignedPost,
  type ImportUploadForm,
  type ImportView,
} from '@truffe-pet-health/shared/api/imports';
import { IMPORT_LIMITS, IMPORT_TIMING } from '@truffe-pet-health/shared/imports/limits';
import { ID_SCOPES, s3Keys } from '@truffe-pet-health/shared/model/keys';
import { batchGetDocuments, documentNotAvailable } from '../../documents/repository.ts';
import { documentsBucket, documentsS3 } from '../../documents/storage.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { idFromKey } from '../../platform/deterministic-id.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '../../platform/errors.ts';
import { errorResponse, json } from '../../platform/http.ts';
import { rateLimit, route } from '../../platform/middleware/index.ts';
import { readOwnerContext } from '../../platform/owner-context.ts';
import { loadOwnedPet } from '../../platform/ownership.ts';
import { logger } from '../../platform/logger.ts';
import { readAiRuntimeConfig, type AiRuntimeConfig } from '../../ai-config/read.ts';
import { assertCanStartAi, computeAllowance, readAllowanceInputs } from '../allowance.ts';
import { requireDisc2 } from '../disc2.ts';
import { IMPORT_CREATE_IP_RATE_LIMIT, IMPORT_CREATE_SUB_RATE_LIMIT } from '../rate-limits.ts';
import {
  buildImportFile,
  buildImportMeta,
  canonicalRequestHash,
  createImport,
  fileIdOf,
  getImportDetail,
} from '../repository.ts';
import { idempotencyKeyOf, importsNow, unavailableResponse } from './common.ts';
import { buildImportView } from './view.ts';
import type { HttpEvent, PlatformContext } from '../../platform/middleware/index.ts';

export interface CreateImportInput {
  sub: string;
  /** Raw `Idempotency-Key` header value. */
  idempotencyKey: string;
  request: ImportCreate;
  correlationId?: string | undefined;
  /** Called once the request is known NOT to be a replay, after DISC-2 (rate limits, 429). */
  admit?: (() => Promise<void>) | undefined;
}

export interface CreateImportResult {
  replay: boolean;
  response: ImportCreateResponse;
}

/** 400 `too_many_files` / `too_many_pages` carrying the configured maximum (CL-12). */
const overConfiguredLimit = (code: 'too_many_files' | 'too_many_pages', max: number) =>
  new ValidationError({ details: { issues: [{ path: ['body'], code, params: { max } }] } });

/** Source count and browser page estimates against the configured limits (the schema keeps the absolute 10 and 30). */
function checkConfiguredCounts(request: ImportCreate, config: AiRuntimeConfig): void {
  const { maxFiles, maxPages } = config.fileLimits;
  const uploads = request.files ?? [];
  if (uploads.length + (request.vaultDocIds ?? []).length > maxFiles) {
    throw overConfiguredLimit('too_many_files', maxFiles);
  }
  if (uploads.reduce((n, f) => n + (f.estimatedPages ?? 1), 0) > maxPages) {
    throw overConfiguredLimit('too_many_pages', maxPages);
  }
}

const idempotencyKeyReused = (): ConflictError =>
  new ConflictError({ details: { reason: 'idempotency_key_reused' } });

/** A label without control characters and at most 120 characters (CL-32: never logged). */
const cleanLabel = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined;
  const cleaned = raw
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned === '' ? undefined : cleaned.slice(0, IMPORT_LIMITS.labelMax);
};

/** Presigned POST of one uploaded file: exact key, pinned type, exact size, 600 s, no tagging or ACL field (006 D5). */
async function createImportUploadPost(input: {
  sub: string;
  importId: string;
  fileId: string;
  mime: string;
  sizeBytes: number;
  now: Date;
}): Promise<ImportPresignedPost> {
  const post = await createPresignedPost(documentsS3(), {
    Bucket: documentsBucket(),
    Key: s3Keys.importStaging(input.sub, input.importId, input.fileId),
    Fields: { 'Content-Type': input.mime },
    Conditions: [
      ['content-length-range', input.sizeBytes, input.sizeBytes],
      ['eq', '$Content-Type', input.mime],
    ],
    Expires: IMPORT_TIMING.postExpirySeconds,
  });
  return {
    url: post.url,
    fields: post.fields,
    expiresAt: new Date(input.now.getTime() + IMPORT_TIMING.postExpirySeconds * 1000).toISOString(),
  };
}

/** The forms of the files still `uploading` (a replay re-issues them, a first call issues all). */
async function uploadForms(
  sub: string,
  importId: string,
  files: readonly PlainItem[],
  now: Date,
): Promise<ImportUploadForm[]> {
  const pending = files.filter((f) => f.source === 'upload' && f.status === 'uploading');
  return Promise.all(
    pending.map(async (file) => ({
      fileId: fileIdOf(file),
      index: Number(file.index),
      upload: await createImportUploadPost({
        sub,
        importId,
        fileId: fileIdOf(file),
        mime: String(file.declaredMime),
        sizeBytes: Number(file.declaredSize),
        now,
      }),
    })),
  );
}

async function responseOf(
  sub: string,
  meta: PlainItem,
  files: readonly PlainItem[],
  timeZone: string,
  now: Date,
): Promise<ImportCreateResponse> {
  const importId = String(meta.PK).replace(/^IMPORT#/, '');
  const view: ImportView = buildImportView({ meta, files, now, timeZone });
  // CR-007-12: presigned POSTs are issued only while the import is a draft (never again after submit)
  const uploads = meta.status === 'draft' ? await uploadForms(sub, importId, files, now) : [];
  return { import: view, uploads };
}

export async function requestImportCreate(input: CreateImportInput): Promise<CreateImportResult> {
  const { sub, request } = input;
  const now = importsNow();
  const importId = idFromKey(sub, ID_SCOPES.import, input.idempotencyKey);
  const requestHash = canonicalRequestHash({
    target: request.target,
    files: (request.files ?? []).map((f) => ({
      mime: f.mime,
      sizeBytes: f.sizeBytes,
      label: f.label,
    })),
    vaultDocIds: request.vaultDocIds ?? [],
  });

  // 1. Replay first: a retried request never fails on DISC-2, a limit or a pet that changed meanwhile.
  const existing = await getImportDetail(sub, importId, { consistent: true, now });
  if (existing !== undefined) {
    if (existing.meta.requestHash !== requestHash) throw idempotencyKeyReused();
    const owner = await readOwnerContext(sub);
    return {
      replay: true,
      response: await responseOf(sub, existing.meta, existing.files, owner.timeZone, now),
    };
  }

  // 2. DISC-2, then the rate limits.
  await requireDisc2(sub, now);
  await input.admit?.();

  // 3. Configured limits (CL-12, strongly consistent, never cached), then the vault documents: owned (404 otherwise) and `available` (409), counted in the 10 files and 30 pages.
  const config = await readAiRuntimeConfig({ consistent: true });
  checkConfiguredCounts(request, config);
  const vaultIds = request.vaultDocIds ?? [];
  const vaultDocs =
    vaultIds.length === 0 ? [] : await batchGetDocuments(sub, vaultIds, { consistent: true, now });
  if (vaultDocs.length !== vaultIds.length) throw new NotFoundError();
  for (const doc of vaultDocs) {
    if (doc.status !== 'available') throw documentNotAvailable(doc.status);
  }
  const uploads = request.files ?? [];
  const totalPages =
    uploads.reduce((n, f) => n + (f.estimatedPages ?? 1), 0) +
    vaultDocs.reduce((n, d) => n + (typeof d.pages === 'number' ? d.pages : 1), 0);
  if (totalPages > config.fileLimits.maxPages) {
    throw new LimitReachedError({
      details: { limit: 'import_pages', max: config.fileLimits.maxPages },
    });
  }

  // 4. Target pet (never cached, a deny is never cached).
  if (request.target.kind === 'pet') {
    await loadOwnedPet(sub, request.target.petId, { requireActive: true, consistent: true });
  }

  // 5. Global pause and monthly counter, fast refusals (D22: the reservation itself is made at submit).
  const inputs = await readAllowanceInputs(sub, now, { config });
  const owner = inputs.owner;
  assertCanStartAi(computeAllowance(inputs));

  // 6. META + FILE# in one transaction.
  const meta = buildImportMeta({
    sub,
    importId,
    target: request.target,
    keepOriginals: true,
    fileCount: uploads.length + vaultDocs.length,
    filesPending: uploads.length,
    requestHash,
    limits: { maxFiles: config.fileLimits.maxFiles, maxPages: config.fileLimits.maxPages },
    now,
  });
  const files: PlainItem[] = [
    ...uploads.map((f, i) =>
      buildImportFile({
        importId,
        fileId: idFromKey(sub, ID_SCOPES.importFile, `${importId}#${i}`),
        index: i,
        source: 'upload',
        label: cleanLabel(f.label),
        declaredMime: f.mime,
        declaredSize: f.sizeBytes,
        now,
      }),
    ),
    ...vaultDocs.map((doc, j) => {
      const index = uploads.length + j;
      return buildImportFile({
        importId,
        fileId: idFromKey(sub, ID_SCOPES.importFile, `${importId}#${index}`),
        index,
        source: 'vault',
        docId: String(doc.SK).replace(/^DOC#/, ''),
        label: cleanLabel(typeof doc.title === 'string' ? doc.title : undefined),
        pages: typeof doc.pages === 'number' ? doc.pages : 1,
        pageSizes: Array.isArray(doc.pageSizes) ? (doc.pageSizes as [number, number][]) : undefined,
        now,
      });
    }),
  ];
  const created = await createImport({ meta, files });
  if (created.outcome === 'key_reused') throw idempotencyKeyReused();
  if (created.outcome === 'replay') {
    return {
      replay: true,
      response: await responseOf(sub, created.meta, created.files, owner.timeZone, now),
    };
  }
  logger.info('import created', {
    event: 'ImportCreated',
    correlationId: input.correlationId,
    importId,
    uploads: uploads.length,
    vaultSources: vaultDocs.length,
  });
  return {
    replay: false,
    response: await responseOf(sub, created.meta, created.files, owner.timeZone, now),
  };
}

/** The create limits run AFTER the replay check: `requestImportCreate` calls `admit` only for a first request. */
const admitCreate = (event: HttpEvent, context: PlatformContext) => async (): Promise<void> => {
  const limiter = rateLimit([IMPORT_CREATE_SUB_RATE_LIMIT, IMPORT_CREATE_IP_RATE_LIMIT]);
  await (limiter.before as (request: unknown) => Promise<void>)({ event, context });
};

export const postImport = route<undefined, undefined, ImportCreate>(
  { schemas: { body: ImportCreateSchema } },
  async ({ auth, body, event, context, correlationId }) => {
    let result: CreateImportResult;
    try {
      result = await requestImportCreate({
        sub: auth.sub,
        idempotencyKey: idempotencyKeyOf(event.headers ?? {}),
        request: body,
        correlationId,
        admit: admitCreate(event, context),
      });
    } catch (err) {
      if (err instanceof RateLimitedError) {
        const retryAfter = Number(err.details?.retryAfter);
        return errorResponse(429, err.toApiError(), {
          correlationId,
          ...(Number.isFinite(retryAfter) && { headers: { 'retry-after': String(retryAfter) } }),
        });
      }
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
    if (result.replay) {
      return json(200, result.response, {
        correlationId,
        headers: { 'idempotent-replay': 'true' },
      });
    }
    return json(201, result.response, { correlationId });
  },
);
