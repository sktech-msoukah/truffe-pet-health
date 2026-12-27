// `POST /v1/imports/{importId}/accept-remaining` (007, CL-19) [US-047] [FR-139] [FR-140] [NFR-034]: accepts every undecided
// proposal at once. Refused with 409 `ACKNOWLEDGEMENT_REQUIRED { proposals }` while an undecided proposal has an
// unacknowledged flagged field, and with 400 `VALIDATION_FAILED` when one fails the manual-entry validation. Duplicates
// keep their action (default `skip`). `If-Match` is the import version: it is claimed first (one META write, `version`
// bump), so a concurrent PATCH of the import fails cleanly; the proposal writes are then conditional on each proposal's
// version (a proposal edited meanwhile is left undecided and the client reloads). Rate scope `imports-write-sub`.
import { ImportIdParamsSchema } from '@truffe-pet-health/shared/api/imports';
import { etagHeaders, expectedVersion } from '../../pets/common.ts';
import { AcknowledgementRequiredError, ResourceReadOnlyError } from '../../platform/errors.ts';
import { json } from '../../platform/http.ts';
import { logger } from '../../platform/logger.ts';
import { route } from '../../platform/middleware/index.ts';
import { validationFailed, type ValidationIssue } from '../../platform/middleware/validate.ts';
import { pendingFlags } from '../proposal-body.ts';
import { IMPORT_WRITE_RATE_LIMIT } from '../rate-limits.ts';
import { patchImportMeta, proposalIdOf, queryProposals, updateProposal } from '../repository.ts';
import { buildValidationEnv, decisionOf, issuesOf } from '../review-model.ts';
import { importsNow, loadImportDetail, unavailableResponse } from './common.ts';
import { PATCHABLE_STATUSES, readOnlyReasonOf } from './patch.ts';
import { getReview } from './review.ts';
import { importConflict } from './view.ts';

export interface AcceptRemainingInput {
  sub: string;
  importId: string;
  expectedVersion: number;
  correlationId?: string | undefined;
}

/** Accepts every undecided proposal; returns the number accepted. */
export async function acceptRemaining(input: AcceptRemainingInput): Promise<number> {
  const { sub, importId } = input;
  const now = importsNow();
  const detail = await loadImportDetail(sub, importId, now);
  if (!(PATCHABLE_STATUSES as readonly unknown[]).includes(detail.meta.status)) {
    throw new ResourceReadOnlyError({ details: { reason: readOnlyReasonOf(detail.meta.status) } });
  }
  if (Number(detail.meta.version) !== input.expectedVersion)
    throw await importConflict(sub, importId, now);

  const proposals = await queryProposals(importId, { now });
  const undecided = proposals.filter((p) => decisionOf(p) === 'undecided');
  const blocked = undecided.filter((p) => pendingFlags(p).length > 0).map(proposalIdOf);
  if (blocked.length > 0)
    throw new AcknowledgementRequiredError({ details: { proposals: blocked } });
  const env = await buildValidationEnv(sub, detail.meta, proposals, now);
  const issues: ValidationIssue[] = [];
  for (const p of undecided) {
    for (const issue of issuesOf(p, env)) {
      issues.push({ path: ['proposals', proposalIdOf(p), ...issue.path], code: issue.code });
    }
  }
  if (issues.length > 0) throw validationFailed(issues);

  const claimed = await patchImportMeta({
    sub,
    importId,
    expectedVersion: input.expectedVersion,
    statuses: PATCHABLE_STATUSES,
    set: {},
    now,
  });
  if (claimed.outcome === 'not_found') throw await importConflict(sub, importId, now);
  if (claimed.outcome === 'conflict') {
    if (!(PATCHABLE_STATUSES as readonly unknown[]).includes(claimed.current.status)) {
      throw new ResourceReadOnlyError({
        details: { reason: readOnlyReasonOf(claimed.current.status) },
      });
    }
    throw await importConflict(sub, importId, now);
  }

  let accepted = 0;
  for (const p of undecided) {
    const result = await updateProposal({
      importId,
      sk: String(p.SK),
      expectedVersion: Number(p.version),
      requireDecision: 'undecided',
      set: { decision: 'accepted', decidedAt: now.toISOString() },
    });
    if (result.outcome === 'updated') accepted += 1;
    else {
      logger.info('import proposal left undecided', {
        event: 'ImportAcceptRemainingSkipped',
        correlationId: input.correlationId,
        importId,
        outcome: result.outcome,
      });
    }
  }
  logger.info('import proposals accepted', {
    event: 'ImportAcceptRemaining',
    correlationId: input.correlationId,
    importId,
    accepted,
  });
  return accepted;
}

interface ImportPath {
  importId: string;
}

export const postAcceptRemaining = route<ImportPath>(
  { schemas: { path: ImportIdParamsSchema }, rateLimit: [IMPORT_WRITE_RATE_LIMIT] },
  async ({ auth, path, event, correlationId }) => {
    try {
      await acceptRemaining({
        sub: auth.sub,
        importId: path.importId,
        expectedVersion: expectedVersion(event.headers ?? {}),
        correlationId,
      });
      const { review, version } = await getReview(auth.sub, path.importId);
      return json(200, review, { correlationId, headers: etagHeaders(version) });
    } catch (err) {
      const unavailable = unavailableResponse(err, correlationId);
      if (unavailable !== undefined) return unavailable;
      throw err;
    }
  },
);
