// Lambda `truffe-pet-health-<env>-api-reports` (011, T014) [US-059] [FR-177] [FR-180] [NFR-010] [NFR-011].
//   POST /v1/pets/{petId}/summary   health summary PDF, synchronous, nothing stored (contract: generateHealthSummary)
// Chain: JWT + session guard + acceptance gate (409) -> 415/400 validation -> `summary-pdf-sub` 20/h fail closed (429/503)
// -> ownership (404 for another user or a `deleting` pet, in `loadSummaryData`) -> model -> PDFKit (12 s budget) ->
// 4 MB guard (503 `summary_too_large`) -> binary response. Logs: ids, codes, counts, section ids only (CL-32): never the
// pet name, a record text, an owner value or the PDF.
import { PetIdParamsSchema } from '@truffe-pet-health/shared/api/pets';
import { SummaryRequestSchema, type SummaryRequest } from '@truffe-pet-health/shared/api/reports';
import {
  SUMMARY_LIMITS,
  SUMMARY_RATE_LIMIT,
  SUMMARY_RATE_SCOPE,
} from '@truffe-pet-health/shared/reports/limits';
import { AppError, ServiceUnavailableError } from '../platform/errors.ts';
import { PDF_CONTENT_TYPE } from '../platform/http.ts';
import { logger } from '../platform/logger.ts';
import { withPlatform, route } from '../platform/middleware/index.ts';
import type { RateLimitOptions } from '../platform/middleware/rate-limit.ts';
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { loadSummaryData } from './data.ts';
import { buildSummaryModel } from './model.ts';
import { renderSummaryPdf, RenderBudgetError } from './pdf/document.ts';

/** Explicit registration (`sideEffects: false` bundles never rely on a bare side-effect import). Marker asserted by check-bundles. */
export const registerReportsRoutes = (): string => 'reports.routes-registered';

/** Render budget (CL-08): longer than this answers 503 without a detail. */
export const RENDER_BUDGET_MS = 12_000;
let renderBudgetMs = RENDER_BUDGET_MS;
/** Test seam: shrink (or restore with no argument) the render budget. */
export const setRenderBudgetMs = (ms: number = RENDER_BUDGET_MS): void => {
  renderBudgetMs = ms;
};

export const SUMMARY_PATH = '/v1/pets/{petId}/summary';
export const SUMMARY_FILENAME = 'health-summary.pdf';

/** Per-hour limit from `SUMMARY_RATE_LIMIT_PER_HOUR` (positive integer); anything else falls back to the default (20). */
export const summaryRateLimitFromEnv = (raw: string | undefined): number => {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return SUMMARY_RATE_LIMIT.max;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 1 && n <= 100_000 ? n : SUMMARY_RATE_LIMIT.max;
};

export const SUMMARY_RATE_LIMIT_OPTIONS: RateLimitOptions = {
  scope: SUMMARY_RATE_SCOPE,
  key: 'sub',
  limit: summaryRateLimitFromEnv(process.env.SUMMARY_RATE_LIMIT_PER_HOUR),
  windowSec: SUMMARY_RATE_LIMIT.windowSeconds,
  failOpen: SUMMARY_RATE_LIMIT.failOpen, // CL-26: abusable, CPU-bound scope: 503 when the limiter store is down
};

class RenderTimeoutError extends Error {}

async function withBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new RenderTimeoutError('render budget exceeded')), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const failureCode = (err: unknown): string =>
  err instanceof AppError
    ? err.code
    : err instanceof RenderTimeoutError || err instanceof RenderBudgetError
      ? 'RENDER_TIMEOUT'
      : 'INTERNAL_ERROR';

export const postSummary = route<{ petId: string }, undefined, SummaryRequest>(
  {
    schemas: { path: PetIdParamsSchema, body: SummaryRequestSchema },
    rateLimit: [SUMMARY_RATE_LIMIT_OPTIONS],
  },
  async ({ auth, path, body, correlationId }) => {
    const started = Date.now();
    try {
      const now = new Date(started);
      const data = await loadSummaryData(auth.sub, path.petId, body, now);
      const model = buildSummaryModel(data, body, { now });
      if (model.skippedRecordIds.length > 0) {
        logger.warn('SummaryUnconfirmedRecordSkipped', {
          petId: path.petId,
          count: model.skippedRecordIds.length,
        });
      }
      let bytes: Uint8Array;
      try {
        const renderStart = Date.now();
        bytes = await withBudget(
          renderSummaryPdf(model, { deadlineMs: renderStart + renderBudgetMs }),
          renderBudgetMs,
        );
        // A synchronous render keeps the timer from firing: check the elapsed time too.
        if (Date.now() - renderStart > renderBudgetMs) throw new RenderTimeoutError('budget');
      } catch (err) {
        if (err instanceof RenderTimeoutError || err instanceof RenderBudgetError) {
          throw new ServiceUnavailableError({ cause: err });
        }
        throw err;
      }
      if (bytes.byteLength > SUMMARY_LIMITS.maxPdfBytes) {
        throw new ServiceUnavailableError({ details: { reason: 'summary_too_large' } });
      }
      logger.info('SummaryGenerated', {
        petId: path.petId,
        sections: model.sections.map((s) => s.id),
        language: body.language,
        bytes: bytes.byteLength,
        ms: Date.now() - started,
      });
      return {
        statusCode: 200,
        isBase64Encoded: true,
        body: Buffer.from(bytes).toString('base64'),
        headers: {
          'content-type': PDF_CONTENT_TYPE,
          'content-disposition': `attachment; filename="${SUMMARY_FILENAME}"`,
          'cache-control': 'no-store',
          ...(correlationId !== undefined && { 'x-correlation-id': correlationId }),
        },
      };
    } catch (err) {
      logger.warn('SummaryFailed', { code: failureCode(err) });
      throw err;
    }
  },
);

export const routes: HttpRoute[] = [{ method: 'POST', path: SUMMARY_PATH, handler: postSummary }];

registerReportsRoutes();
initRateLimitDeps();

export const handler = withPlatform(httpRouter(routes));
