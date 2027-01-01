// `POST /v1/imports/{importId}/submit` (007, CL-04, CL-30, CL-31; data-model 007 steps 2 and 4) [FR-123] [FR-126]
// [NFR-010] [NFR-011]: `draft -> queued`. One `ListObjectsV2` finds the uploads that never arrived (`upload_missing`),
// then ONE transaction [META (pins processor, model, configuration; `expiresAt = createdAt + 30 d`), QUOTA reserve under
// the monthly limit, FILE# updates]; the one-shot trigger (D1) follows. A call on an already submitted import answers 200
// with the current view (idempotent). Rate scope `imports-write-sub`. Logs: ids, statuses and counts only.
import { ImportIdParamsSchema, type ImportView } from '@truffe-pet-health/shared/api/imports';
import { etagHeaders } from '../../pets/common.ts';
import { NotFoundError } from '../../platform/errors.ts';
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
import { quotaMonthOf } from '../quota.ts';
import { IMPORT_AI_RUN_RATE_LIMIT } from '../rate-limits.ts';
import { findMissingUploads, submitImport } from '../repository.ts';
import { triggerIfReady } from '../trigger.ts';
import {
  aiConfigVersion,
  asUnavailable,
  idempotencyKeyOf,
  importsNow,
  loadImportDetail,
  pinnedPromptVersion,
  unavailableResponse,
} from './common.ts';
import { viewOfDetail } from './view.ts';

const MAX_ATTEMPTS = 3;

export interface SubmitImportInput {
  sub: string;
  importId: string;
  correlationId?: string | undefined;
}

export async function submitImportRoute(input: SubmitImportInput): Promise<ImportView> {
  const { sub, importId } = input;
  const now = importsNow();
  const owner = await readOwnerContext(sub);
  const quotaMonth = quotaMonthOf(owner.timeZone, now);
  // QUOTA#, CONFIG#ai and AISPEND# strongly consistent, once per request (CL-14: one version pinned, never a mix).
  const inputs = await readAllowanceInputs(sub, now, { owner });
  const allowance = computeAllowance(inputs);
  const { config } = inputs;
  const monthlyLimit = config.monthlyImportQuota;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const detail = await loadImportDetail(sub, importId, now);
    // Already submitted (or confirmed, failed, ...): the current view, nothing written.
    if (detail.meta.status !== 'draft') return viewOfDetail(sub, detail, now);

    let missing: string[];
    try {
      missing = await findMissingUploads(sub, importId, detail.files);
    } catch (err) {
      throw asUnavailable(err);
    }
    // CL-04: a paused AI refuses before any write, the draft is kept (its 1-day TTL runs on).
    assertAiNotPaused(allowance);
    // The pins: processor from the extractor mode (CL-31), model, its settings and the configuration version (CL-14).
    const processor = await resolveProcessor();
    const result = await submitImport({
      sub,
      importId,
      meta: detail.meta,
      files: detail.files,
      expectedVersion: Number(detail.meta.version),
      missingFileIds: missing,
      pins: {
        processor,
        modelId: config.effectiveModelId,
        modelSettings: settingsFor(config, config.effectiveModelId),
        configVersion: configVersionPin(config) ?? aiConfigVersion(),
        promptVersion: pinnedPromptVersion(),
      },
      quotaMonth,
      monthlyLimit,
      now,
    });
    switch (result.outcome) {
      case 'quota_exceeded':
        throw quotaExceededError({
          max: monthlyLimit,
          used: result.usage.importsCounted,
          resetsOn: allowance.resetsOn,
        });
      case 'not_found':
        throw new NotFoundError();
      case 'not_draft':
      case 'version_conflict':
      case 'files_changed':
        continue;
      case 'submitted': {
        let triggered = 'not_applicable';
        if (result.status === 'queued') triggered = await triggerIfReady(importId, now);
        logger.info('import submitted', {
          event: 'ImportSubmitted',
          correlationId: input.correlationId,
          importId,
          status: result.status,
          missingUploads: missing.length,
          trigger: triggered,
        });
        return viewOfDetail(sub, await loadImportDetail(sub, importId, now), now);
      }
    }
  }
  // Three lost races: the import keeps changing under us, the client retries.
  throw asUnavailable(new Error('submit contended'), 1);
}

interface ImportPath {
  importId: string;
}

export const postSubmit = route<ImportPath>(
  { schemas: { path: ImportIdParamsSchema }, rateLimit: [IMPORT_AI_RUN_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    try {
      idempotencyKeyOf(event.headers ?? {});
      const view = await submitImportRoute({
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
