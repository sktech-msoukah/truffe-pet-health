// `GET /v1/imports/{importId}/review` (007, CL-11, CL-16 to CL-19; data-model 007-D) [US-047] [FR-130] [FR-136] [FR-137]
// [FR-138] [FR-139] [FR-140] [NFR-010]: the import, the page list, every proposal with its flags and validation issues,
// and the summary counts. Available from `ready_for_review` to `confirmed` (read-only once confirming); 409
// `RESOURCE_READ_ONLY { reason: 'import_not_ready' }` before. Reads are strongly consistent. Logs: ids and counts only.
import {
  ImportIdParamsSchema,
  ImportReviewSchema,
  type ImportReview,
} from '@truffe-pet-health/shared/api/imports';
import { etagHeaders } from '../../pets/common.ts';
import type { PlainItem } from '../../platform/ddb-errors.ts';
import { ResourceReadOnlyError } from '../../platform/errors.ts';
import { json, parseResponseBody } from '../../platform/http.ts';
import { route } from '../../platform/middleware/index.ts';
import type { ValidationIssue } from '../../platform/middleware/validate.ts';
import { proposalIdOf, queryPageResults, queryProposals } from '../repository.ts';
import {
  buildValidationEnv,
  decisionOf,
  issuesOf,
  summaryOf,
  toProposalView,
  toReviewPages,
} from '../review-model.ts';
import { importsNow, loadImportDetail, unavailableResponse } from './common.ts';
import { viewOfDetail } from './view.ts';

/** Stored statuses the review is available in. */
export const REVIEW_STATUSES = [
  'ready_for_review',
  'partially_completed',
  'confirming',
  'confirmed',
] as const;

const order = (a: PlainItem, b: PlainItem): number => String(a.SK).localeCompare(String(b.SK));

export async function getReview(
  sub: string,
  importId: string,
): Promise<{ review: ImportReview; version: number }> {
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  if (!(REVIEW_STATUSES as readonly unknown[]).includes(detail.meta.status)) {
    throw new ResourceReadOnlyError({ details: { reason: 'import_not_ready' } });
  }
  const [proposalItems, pageItems] = await Promise.all([
    queryProposals(importId, { now }),
    queryPageResults(importId),
  ]);
  const proposals = [...proposalItems].sort(order);
  const open =
    detail.meta.status === 'ready_for_review' || detail.meta.status === 'partially_completed';
  const issues = new Map<string, readonly ValidationIssue[]>();
  if (open) {
    const env = await buildValidationEnv(sub, detail.meta, proposals, now);
    for (const p of proposals) {
      if (decisionOf(p) === 'rejected') continue;
      const found = issuesOf(p, env);
      if (found.length > 0) issues.set(proposalIdOf(p), found);
    }
  }
  const view = await viewOfDetail(sub, detail, now);
  const review = parseResponseBody(ImportReviewSchema, {
    import: view,
    pages: toReviewPages(pageItems, detail.files),
    proposals: proposals.map((p) => toProposalView(p, issues.get(proposalIdOf(p)) ?? [])),
    summary: summaryOf(detail.meta, proposals, issues),
  });
  return { review, version: view.version };
}

interface ImportPath {
  importId: string;
}

export const getImportReview = route<ImportPath>(
  { schemas: { path: ImportIdParamsSchema } },
  async ({ auth, path, correlationId }) => {
    try {
      const { review, version } = await getReview(auth.sub, path.importId);
      return json(200, review, { correlationId, headers: etagHeaders(version) });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
  },
);
