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
import { NotFoundError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import { readOwnerContext } from '../../platform/owner-context.ts';
import { logger } from '../../platform/logger.ts';
import { configVersionPin, settingsFor } from '../../ai-config/read.ts';
import { resolveProcessor } from '../ai/mode.ts';
import {
  assertAiNotPaused,
  computeAllowance,
  quotaExceededError,
  readAllowanceInputs,
} from '../allowance.ts';
import { hasOwnerWork } from '../owner-work.ts';
import { quotaMonthOf } from '../quota.ts';
import { IMPORT_AI_RUN_RATE_LIMIT } from '../rate-limits.ts';
import {
  failStaleFile,
  fileIdOf,
  queryPageResults,
  queryProposals,
  resetFailedPages,
  type PlainItem,
  retryImport,
} from '../repository.ts';
import { canRetry, deriveImportState } from '../status.ts';
import { triggerIfReady } from '../trigger.ts';
import {
  asUnavailable,
  idempotencyKeyOf,
  aiConfigVersion,
  importsNow,
  loadImportDetail,
  pinnedPromptVersion,
  unavailableResponse,
} from './common.ts';
import { viewOfDetail } from './view.ts';

const MAX_ATTEMPTS = 2;

/** Same grace as the worker's `UPLOAD_GRACE_MS` (CL-04): a file still `uploading`/`checking` this long after submit is lost. */
const UPLOAD_GRACE_MS = 10 * 60_000;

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

/**
 * CR-007-01: files whose preparation never completed (no scan event, doc-processor out of retries) keep `filesPending > 0`,
 * so the trigger could never fire and the worker's own `upload_missing` pass was unreachable. Retry ends them here, one
 * transaction per file (file `upload_missing` + `filesPending - 1`), so the trigger below can start the worker.
 */
async function failStaleFiles(
  importId: string,
  meta: PlainItem,
  files: readonly PlainItem[],
  now: Date,
): Promise<number> {
  const submitted = Date.parse(String(meta.submittedAt));
  if (!Number.isFinite(submitted) || now.getTime() - submitted < UPLOAD_GRACE_MS) return 0;
  let ended = 0;
  for (const file of files) {
    if (file.status !== 'uploading' && file.status !== 'checking') continue;
    if (await failStaleFile(importId, fileIdOf(file), now)) ended += 1;
  }
  return ended;
}

/** Failed pages back to `attempts = 0` and the files that failed only through their pages back to `queued` (idempotent). */
async function resetAndRequeue(importId: string, files: readonly PlainItem[]): Promise<number> {
  const failedPages = (await queryPageResults(importId)).filter((p) => p.outcome === 'failed');
  await resetFailedPages(
    importId,
    failedPages.map((p) => String(p.SK)),
  );
  await requeueFailedFiles(
    importId,
    files.filter((f) => f.status === 'failed' && f.reason === 'all_pages_failed').map(fileIdOf),
  );
  return failedPages.length;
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
  // QUOTA#, CONFIG#ai and AISPEND# strongly consistent, once per request (CL-04, CL-14).
  const inputs = await readAllowanceInputs(sub, now, { owner });
  const allowance = computeAllowance(inputs);
  const { config } = inputs;
  const monthlyLimit = config.monthlyImportQuota;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const detail = await loadImportDetail(sub, importId, now);
    const state = deriveImportState(detail.meta, now);
    // CR-007-14: a resend of a retry that already worked finds the import running again: answer the current view.
    if (!state.derived && (state.status === 'queued' || state.status === 'processing')) {
      // CR-007-21: the first call may have died after the status change: finish the idempotent steps, then trigger
      // (both are no-ops when nothing is stale, `triggeredAt` is set or files are still pending).
      try {
        // CR-007-27: while no run can be active (`queued`, not triggered) redo the failed-page reset and the file requeue too
        if (detail.meta.status === 'queued' && detail.meta.triggeredAt === undefined) {
          await resetAndRequeue(importId, detail.files);
        }
        await failStaleFiles(importId, detail.meta, detail.files, now);
      } catch (err) {
        throw asUnavailable(err);
      }
      const trigger = await triggerIfReady(importId, now);
      logger.info('import retry replayed', {
        event: 'ImportRetryReplayed',
        correlationId: input.correlationId,
        importId,
        trigger,
      });
      return viewOfDetail(sub, await loadImportDetail(sub, importId, now), now);
    }
    if (!canRetry(state)) throw notRetryable();
    // R-32: a retry re-reads the pages and rewrites the proposals and groups: refused once the owner has worked on them.
    if (
      detail.meta.status === 'partially_completed' &&
      hasOwnerWork(detail.meta, await queryProposals(importId))
    ) {
      throw new ResourceReadOnlyError({ details: { reason: 'review_in_progress' } });
    }
    // CL-04: every retry is new AI work (also from `partially_completed`): refused while paused, nothing written.
    assertAiNotPaused(allowance);

    const result = await retryImport({
      sub,
      importId,
      meta: detail.meta,
      expectedVersion: Number(detail.meta.version),
      currentMonth: quotaMonthOf(owner.timeZone, now),
      monthlyLimit,
      // Fresh pins only when the retry reserves again (a `failed` import); `partially_completed` keeps its own (CL-14).
      pins: {
        processor: await resolveProcessor(),
        modelId: config.effectiveModelId,
        modelSettings: settingsFor(config, config.effectiveModelId),
        configVersion: configVersionPin(config) ?? aiConfigVersion(),
        promptVersion: pinnedPromptVersion(),
      },
      now,
    });
    if (result.outcome === 'not_found') throw new NotFoundError();
    if (result.outcome === 'quota_exceeded') {
      throw quotaExceededError({
        max: monthlyLimit,
        used: result.usage.importsCounted,
        resetsOn: allowance.resetsOn,
      });
    }
    if (result.outcome === 'conflict') continue;

    let pagesReset = 0;
    let staleEnded = 0;
    try {
      pagesReset = await resetAndRequeue(importId, detail.files);
      staleEnded = await failStaleFiles(importId, detail.meta, detail.files, now);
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
      staleEnded,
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
  { schemas: { path: ImportIdParamsSchema }, rateLimit: [IMPORT_AI_RUN_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    try {
      idempotencyKeyOf(event.headers ?? {});
      const view = await retryImportRoute({
        sub: auth.sub,
        importId: path.importId,
        correlationId,
      });
      return json(200, view, { correlationId, headers: etagHeaders(view.version) });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
  },
);
