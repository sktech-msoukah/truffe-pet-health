// `DELETE /v1/imports/{importId}` (007, CL-25; data-model 007 step 10) [FR-145] [FR-133] [NFR-010]: discard.
// (a) the tombstone transaction (`If-Match`, quota released only for a stored `queued`/`processing` import), (b) the
// children and the uploaded files' objects (deterministic keys, no listing), (c) the tombstone TTL. Allowed in every
// status except `confirming` and `confirmed` (409 `RESOURCE_READ_ONLY`). A repeated DELETE on a `discarded` import resumes
// (b) and (c) without `If-Match` and answers 204. Vault sources are never touched. Logs: ids and counts only.
import { ImportIdParamsSchema } from '@truffe-pet-health/shared/api/imports';
import { expectedVersion } from '../../pets/common.ts';
import { AppError, NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { noContent } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { logger } from '../../platform/logger.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { beginDiscard, completeDiscard, getImportMeta } from '../repository.ts';
import { asUnavailable, importsNow, unavailableResponse } from './common.ts';
import { importConflict } from './view.ts';

export interface DiscardImportInput {
  sub: string;
  importId: string;
  /** `If-Match` (undefined when the header is absent: allowed only to resume a discard already started). */
  expectedVersion: () => number;
  correlationId?: string | undefined;
}

const readOnly = (status: unknown): ResourceReadOnlyError =>
  new ResourceReadOnlyError({
    details: { reason: status === 'confirmed' ? 'import_confirmed' : 'import_confirming' },
  });

/** Steps (b) and (c); an S3 or DynamoDB failure is a retryable 503 (the repeated DELETE resumes). */
async function finish(sub: string, importId: string, now: Date): Promise<void> {
  try {
    await completeDiscard(sub, importId, now);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw asUnavailable(err);
  }
}

export async function discardImport(input: DiscardImportInput): Promise<void> {
  const { sub, importId } = input;
  const now = importsNow();
  const meta = await getImportMeta(sub, importId, { consistent: true, now });
  if (meta === undefined) throw new NotFoundError();
  if (meta.status === 'confirming' || meta.status === 'confirmed') throw readOnly(meta.status);
  // R-33: an aborted confirm left written records behind: they point at this import, so it can no longer be discarded
  if (meta.partialConfirm === true) {
    throw new ResourceReadOnlyError({ details: { reason: 'import_partially_confirmed' } });
  }

  if (meta.status === 'discarded') {
    if (meta.discardStep !== 'done') await finish(sub, importId, now);
    return;
  }

  const result = await beginDiscard({
    sub,
    importId,
    meta,
    expectedVersion: input.expectedVersion(),
    now,
  });
  if (result.outcome === 'not_found') throw new NotFoundError();
  if (result.outcome === 'conflict') {
    if (result.current?.status === 'confirming' || result.current?.status === 'confirmed') {
      throw readOnly(result.current.status);
    }
    if (result.current?.partialConfirm === true) {
      throw new ResourceReadOnlyError({ details: { reason: 'import_partially_confirmed' } });
    }
    if (result.current?.status === 'discarded') {
      if (result.current.discardStep !== 'done') await finish(sub, importId, now);
      return;
    }
    throw await importConflict(sub, importId, now);
  }
  await finish(sub, importId, now);
  logger.info('import discarded', {
    event: 'ImportDiscarded',
    correlationId: input.correlationId,
    importId,
    quotaReleased: result.releasedQuota,
  });
}

interface ImportPath {
  importId: string;
}

export const deleteOneImport = route<ImportPath>(
  { schemas: { path: ImportIdParamsSchema }, rateLimit: [IMPORT_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    try {
      await discardImport({
        sub: auth.sub,
        importId: path.importId,
        expectedVersion: () => expectedVersion(event.headers ?? {}),
        correlationId,
      });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
    return noContent({ correlationId });
  },
);
