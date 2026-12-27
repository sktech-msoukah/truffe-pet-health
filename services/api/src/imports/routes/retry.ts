// `POST /v1/imports/{importId}/retry` (007, CL-26; data-model 007 step 9) [FR-133] [FR-126] [NFR-010]: retry a `failed`
// import (stored, or derived `processing_timeout`) or a `partially_completed` import with no decision yet. One transaction
// [META -> `queued`, QUOTA reserve only when the reservation was released], then the failed pages' attempts and the
// failed files return to `queued` (only pages without a `done` checkpoint are extracted again), then the one-shot trigger.
// Anything else is 409 `RESOURCE_READ_ONLY { reason: 'import_not_retryable' }`. Rate scope `imports-write-sub`.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ImportIdParamsSchema, type ImportView } from '@truffe-pet-health/shared/api/imports';
import { keys } from '@truffe-pet-health/shared/model/keys';
import { etagHeaders } from '../../pets/common.ts';
import { getDocClient, mainTableName } from '../../platform/ddb.ts';
import { isConditionFailed } from '../../pets/common.ts';
import { LimitReachedError, NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { readOwnerContext } from '../../platform/owner-context.ts';
import { logger } from '../../platform/logger.ts';
import { quotaMonthOf } from '../quota.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import {
  fileIdOf,
  queryPageResults,
  queryProposals,
  resetFailedPages,
  retryImport,
} from '../repository.ts';
import { canRetry, deriveImportState } from '../status.ts';
import { triggerIfReady } from '../trigger.ts';
import {
  asUnavailable,
  idempotencyKeyOf,
  importsNow,
  loadImportDetail,
  monthlyImportQuota,
  unavailableResponse,
} from './common.ts';
import { viewOfDetail } from './view.ts';

const MAX_ATTEMPTS = 2;

const notRetryable = (): ResourceReadOnlyError =>
  new ResourceReadOnlyError({ details: { reason: 'import_not_retryable' } });

/** A file that failed only because all its pages failed goes back to `queued` (the worker picks it up again). */
async function requeueFailedFiles(importId: string, fileIds: readonly string[]): Promise<void> {
  for (const fileId of fileIds) {
    try {
      await getDocClient().send(
        new UpdateCommand({
          TableName: mainTableName(),
          Key: keys.importFile(importId, fileId),
          UpdateExpression: 'SET #status = :queued REMOVE #reason',
          ConditionExpression: 'attribute_exists(PK) AND #status = :failed AND #reason = :allPages',
          ExpressionAttributeNames: { '#status': 'status', '#reason': 'reason' },
          ExpressionAttributeValues: {
            ':queued': 'queued',
            ':failed': 'failed',
            ':allPages': 'all_pages_failed',
          },
        }),
      );
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
    }
  }
}

export interface RetryImportInput {
  sub: string;
  importId: string;
  correlationId?: string | undefined;
}

export async function retryImportRoute(input: RetryImportInput): Promise<ImportView> {
  const { sub, importId } = input;
  const now = importsNow();
  const owner = await readOwnerContext(sub);
  const monthlyLimit = monthlyImportQuota();

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const detail = await loadImportDetail(sub, importId, now);
    const state = deriveImportState(detail.meta, now);
    const hasDecision =
      detail.meta.status === 'partially_completed' &&
      (await queryProposals(importId)).some(
        (p) => p.decision !== undefined && p.decision !== 'undecided',
      );
    if (!canRetry(state, { hasDecision })) throw notRetryable();

    const result = await retryImport({
      sub,
      importId,
      meta: detail.meta,
      expectedVersion: Number(detail.meta.version),
      currentMonth: quotaMonthOf(owner.timeZone, now),
      monthlyLimit,
      now,
    });
    if (result.outcome === 'not_found') throw new NotFoundError();
    if (result.outcome === 'quota_exceeded') {
      throw new LimitReachedError({ details: { limit: 'monthly_imports', max: monthlyLimit } });
    }
    if (result.outcome === 'conflict') continue;

    let pagesReset = 0;
    try {
      const failedPages = (await queryPageResults(importId)).filter((p) => p.outcome === 'failed');
      await resetFailedPages(
        importId,
        failedPages.map((p) => String(p.SK)),
      );
      pagesReset = failedPages.length;
      await requeueFailedFiles(
        importId,
        detail.files
          .filter((f) => f.status === 'failed' && f.reason === 'all_pages_failed')
          .map(fileIdOf),
      );
    } catch (err) {
      throw asUnavailable(err);
    }
    const trigger = await triggerIfReady(importId, now);
    logger.info('import retried', {
      event: 'ImportRetried',
      correlationId: input.correlationId,
      importId,
      reserved: result.reserved,
      pagesReset,
      trigger,
    });
    return viewOfDetail(sub, await loadImportDetail(sub, importId, now), now);
  }
  throw asUnavailable(new Error('retry contended'), 1);
}

interface ImportPath {
  importId: string;
}

export const postRetry = route<ImportPath>(
  { schemas: { path: ImportIdParamsSchema }, rateLimit: [IMPORT_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    try {
      idempotencyKeyOf(event.headers ?? {});
      const view = await retryImportRoute({ sub: auth.sub, importId: path.importId, correlationId });
      return json(200, view, { correlationId, headers: etagHeaders(view.version) });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
  },
);
