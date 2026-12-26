// Upload request (006-A, CL-01 to CL-04, CL-08, CL-12) [FR-114] [FR-115] [FR-120] [NFR-010] [NFR-034].
// `POST /v1/documents/uploads` with `Idempotency-Key`: <= 10 files, one `pending_upload` document per file (TTL 1 day) and
// one presigned POST per document. Order: replay check (the same key gives the same `docId`s, answered before any quota or
// rate decision), `date_in_future`, active pets of the caller (strongly consistent, never cached), quota fast refusal
// (`LIMIT_REACHED` `storage_quota`; the quota is re-read uncached before refusing), then ONE transaction
// [ConditionCheck `META` per distinct pet, Put `DOC#` `attribute_not_exists(PK)` per file]. A `DOC#` put that fails with
// an item of the same owner is a replay. Logs: counts and byte totals, never titles, notes or keys.
import type {
  UploadRequest,
  UploadResponse,
  UploadedDocument,
} from '@truffe-pet-health/shared/api/documents';
import { ID_SCOPES } from '@truffe-pet-health/shared/model/keys';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { todayInZone } from '@truffe-pet-health/shared/pets/dates';
import { isTransactionCanceled, transact } from '../pets/common.ts';
import { cancellationReasons } from '../platform/ddb-errors.ts';
import { mainTableName } from '../platform/ddb.ts';
import { withFreshLimit } from '../platform/app-config.ts';
import { idFromKey } from '../platform/deterministic-id.ts';
import {
  ConflictError,
  LimitReachedError,
  NotFoundError,
  ResourceReadOnlyError,
} from '../platform/errors.ts';
import { logger } from '../platform/logger.ts';
import { validationFailed } from '../platform/middleware/validate.ts';
import { readOwnerContext } from '../platform/owner-context.ts';
import { loadOwnedPet } from '../platform/ownership.ts';
import { documentsNow } from './clock.ts';
import { createUploadPost } from './presign.ts';
import {
  batchGetDocuments,
  buildPendingDocument,
  displayState,
  readStorageUsedBytes,
  type DocumentItem,
} from './repository.ts';

export interface RequestUploadsInput {
  sub: string;
  /** Raw `Idempotency-Key` header value (required by the route). */
  idempotencyKey: string;
  request: UploadRequest;
  correlationId?: string | undefined;
  /**
   * Called once a request is known NOT to be a replay and before any other decision (rate limits, 429): a replay of a
   * stored key never consumes a rate-limit slot (003 F-10, review MINOR-3).
   */
  admit?: (() => Promise<void>) | undefined;
}

export interface RequestUploadsResult {
  /** True when the key had already been used: the handler answers 200 + `Idempotent-Replay: true`. */
  replay: boolean;
  response: UploadResponse;
}

/** The response of a stored upload: forms are re-issued only for documents still `pending_upload`. */
async function responseOf(
  sub: string,
  documents: readonly DocumentItem[],
  usage: UploadResponse['usage'],
  now: Date,
): Promise<UploadResponse> {
  const nowMs = now.getTime();
  const out: UploadedDocument[] = await Promise.all(
    documents.map(async (doc) => {
      const state = displayState(doc, nowMs);
      const docId = String(doc.docId);
      if (doc.status !== 'pending_upload') return { docId, status: state.status };
      return {
        docId,
        status: 'pending_upload' as const,
        upload: await createUploadPost({
          sub,
          docId,
          mime: String(doc.declaredMime),
          sizeBytes: Number(doc.declaredSize),
        }),
      };
    }),
  );
  return { documents: out, usage };
}

/**
 * A reused `Idempotency-Key` must describe the same files. The stored items keep the declared type and size of the first
 * request; a different count or a different type or size is a key reused with another body (409 `idempotency_key_reused`).
 * (004/005 store no body fingerprint, so this mirrors their "same key = same answer" rule and only adds the check that
 * the stored items can answer without a schema change.)
 */
function assertSameRequest(
  request: UploadRequest,
  docIds: readonly string[],
  stored: readonly DocumentItem[],
): void {
  const byId = new Map(stored.map((doc) => [String(doc.docId), doc]));
  const same = request.files.every((file, i) => {
    const doc = byId.get(docIds[i]!);
    if (doc === undefined) return true;
    // Items written by older builds or rewritten by the processor may lack the declared fields: nothing to compare.
    const mimeOk = doc.declaredMime === undefined || doc.declaredMime === file.mime;
    const sizeOk = doc.declaredSize === undefined || doc.declaredSize === file.sizeBytes;
    return mimeOk && sizeOk;
  });
  if (!same) throw idempotencyKeyReused();
}

const idempotencyKeyReused = (): ConflictError =>
  new ConflictError({ details: { reason: 'idempotency_key_reused' } });

const usageOf = async (sub: string): Promise<UploadResponse['usage']> => {
  const [usedBytes, decision] = await Promise.all([
    readStorageUsedBytes(sub, true),
    withFreshLimit(() => true),
  ]);
  return { usedBytes: Math.max(0, usedBytes), quotaBytes: decision.limits.storageQuotaBytes };
};

export async function requestUploads(input: RequestUploadsInput): Promise<RequestUploadsResult> {
  const { sub, idempotencyKey, request } = input;
  const now = documentsNow();
  const docIds = request.files.map((_, i) =>
    idFromKey(sub, ID_SCOPES.document, `${idempotencyKey}#${i}`),
  );

  // Replay first: a retried request never fails on the quota or on a pet that changed in between.
  const existing = await batchGetDocuments(sub, docIds, { consistent: true, now });
  if (existing.length === docIds.length) {
    assertSameRequest(request, docIds, existing);
    return { replay: true, response: await responseOf(sub, existing, await usageOf(sub), now) };
  }
  await input.admit?.();

  const today = todayInZone((await readOwnerContext(sub)).timeZone, now);
  const future = request.files.flatMap((file, i) =>
    file.docDate !== undefined && file.docDate > today
      ? [{ path: ['body', 'files', i, 'docDate'], code: 'date_in_future' }]
      : [],
  );
  if (future.length > 0) throw validationFailed(future);

  const petIds = [...new Set(request.files.flatMap((file) => file.petIds))];
  if (petIds.length + request.files.length > 100) {
    throw validationFailed([{ path: ['body', 'files'], code: 'too_many_pets' }]);
  }
  await Promise.all(petIds.map((petId) => loadOwnedPet(sub, petId, { requireActive: true })));

  const requestedBytes = request.files.reduce((sum, file) => sum + file.sizeBytes, 0);
  const usedBytes = Math.max(0, await readStorageUsedBytes(sub, true));
  const decision = await withFreshLimit(
    (limits) => usedBytes + requestedBytes <= limits.storageQuotaBytes,
  );
  if (!decision.allowed) {
    throw new LimitReachedError({
      details: {
        limit: 'storage_quota',
        usedBytes,
        quotaBytes: decision.limits.storageQuotaBytes,
        requestedBytes,
      },
    });
  }
  const usage = { usedBytes, quotaBytes: decision.limits.storageQuotaBytes };

  const items = request.files.map((file, i) =>
    buildPendingDocument({
      sub,
      docId: docIds[i]!,
      title: file.title,
      docType: file.docType,
      docDate: file.docDate,
      petIds: file.petIds,
      notes: file.notes,
      declaredMime: file.mime,
      declaredSize: file.sizeBytes,
      createdLocalDate: today,
      now,
    }),
  );
  const table = mainTableName();
  try {
    await transact([
      ...petIds.map((petId) => ({
        ConditionCheck: {
          TableName: table,
          Key: keys.pet(petId),
          ConditionExpression: '#ownerId = :sub AND #status = :active',
          ExpressionAttributeNames: { '#ownerId': 'ownerId', '#status': 'status' },
          ExpressionAttributeValues: { ':sub': sub, ':active': 'active' },
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
        },
      })),
      ...items.map((Item) => ({
        Put: {
          TableName: table,
          Item,
          ConditionExpression: 'attribute_not_exists(PK)',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD' as const,
        },
      })),
    ]);
  } catch (err) {
    if (!isTransactionCanceled(err)) throw err;
    const reasons = cancellationReasons(err);
    for (let i = 0; i < petIds.length; i += 1) {
      if (reasons[i]?.code !== 'ConditionalCheckFailed') continue;
      const meta = reasons[i]?.item;
      if (meta?.ownerId !== sub || meta.status === 'deleting') throw new NotFoundError();
      throw new ResourceReadOnlyError({ details: { reason: 'pet_not_active' } });
    }
    const replayedCount = reasons
      .slice(petIds.length)
      .filter(
        (reason) => reason.code === 'ConditionalCheckFailed' && reason.item?.ownerId === sub,
      ).length;
    if (replayedCount === 0) throw err;
    // Some ids exist, others do not: the key was first used with fewer files (another body).
    if (replayedCount < docIds.length) throw idempotencyKeyReused();
    // Expired pending items count as absent (the real `now`): a fresh form for them would be discarded as `gone`.
    const stored = await batchGetDocuments(sub, docIds, { consistent: true, now });
    // All ids exist but some expired (TTL not yet applied): not a replay yet; the retry succeeds once they are removed.
    if (stored.length < docIds.length) throw err;
    assertSameRequest(request, docIds, stored);
    return { replay: true, response: await responseOf(sub, stored, usage, now) };
  }

  logger.info('document uploads requested', {
    event: 'DocumentUploadsRequested',
    correlationId: input.correlationId,
    files: items.length,
    pets: petIds.length,
    requestedBytes,
  });
  return { replay: false, response: await responseOf(sub, items, usage, now) };
}
