// Lambda `truffe-pet-health-<env>-api-imports` [US-044] [US-046] [US-047] [US-048] [US-049] [FR-123] [FR-124] [FR-125]
// [FR-126] [FR-133] [FR-134] [FR-145] [NFR-010] [NFR-011] [NFR-014]. The 14 routes (+ the 008 allowance read) of specs/007-ai-import-review/contracts:
//   GET    /v1/me/import-allowance                                   allowance (008 CL-01, no-store)           008 T011
//   GET    /v1/imports                                               list (signed cursor)                      T018
//   POST   /v1/imports                                               create (Idempotency-Key, 429 replay-safe) T018
//   GET    /v1/imports/{importId}                                    status (ETag)                             T018
//   PATCH  /v1/imports/{importId}                                    groups, resolutions, keepOriginals        T018
//   DELETE /v1/imports/{importId}                                    discard (If-Match; 204)                   T018
//   POST   /v1/imports/{importId}/submit                             draft -> queued (Idempotency-Key)         T018
//   POST   /v1/imports/{importId}/retry                              retry (Idempotency-Key)                   T018
//   GET    /v1/imports/{importId}/files/{fileId}/pages               300 s page URLs (no-store)                T018
//   GET    /v1/imports/{importId}/review                             review data                               T019
//   PATCH  /v1/imports/{importId}/proposals/{proposalId}             autosave                                  T019
//   POST   /v1/imports/{importId}/accept-remaining                   accept every undecided                    T019
//   POST   /v1/imports/{importId}/confirm                            save (202 until done)                     T019
//   GET    /v1/imports/{importId}/reminder-proposals                 list                                      T020
//   POST   /v1/imports/{importId}/reminder-proposals/{rpId}          decide                                    T020
// Every route is authenticated (JWT claims + session guard); another owner's import, file or proposal is 404. The domain
// services log ids, statuses and counts only (CL-32): the router never logs request content.
//
// HOW T019 / T020 ADD ROUTES: export the `route(...)` handlers from their own files (`routes/review.ts`, ...), import them
// below and append `{ method, path, handler }` entries to `routes` in the marked sections. Nothing else changes: the
// registration marker, the rate-limit dependencies and `handler` are built once from this array at module load.
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import {
  IMPORT_CONFIRM_RATE_LIMIT,
  IMPORT_CREATE_IP_RATE_LIMIT,
  IMPORT_CREATE_SUB_RATE_LIMIT,
  IMPORT_WRITE_RATE_LIMIT,
} from './rate-limits.ts';
import { getImportAllowance } from './routes/allowance.ts';
import { postAcceptRemaining } from './routes/accept-remaining.ts';
import { postConfirm } from './routes/confirm.ts';
import { postImport } from './routes/create.ts';
import { deleteOneImport } from './routes/discard.ts';
import { getOneImport } from './routes/get.ts';
import { getImports } from './routes/list.ts';
import { getImportReview } from './routes/review.ts';
import { getFilePages } from './routes/pages.ts';
import { patchOneImport } from './routes/patch.ts';
import { patchOneProposal } from './routes/proposal.ts';
import { postRetry } from './routes/retry.ts';
import { reminderProposalRoutes } from './routes/reminder-proposals.ts';
import { postSubmit } from './routes/submit.ts';

export {
  IMPORT_CONFIRM_RATE_LIMIT,
  IMPORT_CREATE_IP_RATE_LIMIT,
  IMPORT_CREATE_SUB_RATE_LIMIT,
  IMPORT_WRITE_RATE_LIMIT,
};

/** Explicit registration (`sideEffects: false` bundles never rely on a bare side-effect import). Marker asserted by check-bundles. */
export const registerImportRoutes = (): string => 'imports.routes-registered';

export const routes: HttpRoute[] = [
  // --- 008 T011: allowance (CL-01) ---------------------------------------------------------------------------------
  { method: 'GET', path: '/v1/me/import-allowance', handler: getImportAllowance },
  // --- T018: lifecycle -------------------------------------------------------------------------------------------
  { method: 'GET', path: '/v1/imports', handler: getImports },
  { method: 'POST', path: '/v1/imports', handler: postImport },
  { method: 'GET', path: '/v1/imports/{importId}', handler: getOneImport },
  { method: 'PATCH', path: '/v1/imports/{importId}', handler: patchOneImport },
  { method: 'DELETE', path: '/v1/imports/{importId}', handler: deleteOneImport },
  { method: 'POST', path: '/v1/imports/{importId}/submit', handler: postSubmit },
  { method: 'POST', path: '/v1/imports/{importId}/retry', handler: postRetry },
  { method: 'GET', path: '/v1/imports/{importId}/files/{fileId}/pages', handler: getFilePages },
  // --- T019: review and confirmation (review, proposals/{proposalId}, accept-remaining, confirm) -------------------
  { method: 'GET', path: '/v1/imports/{importId}/review', handler: getImportReview },
  {
    method: 'PATCH',
    path: '/v1/imports/{importId}/proposals/{proposalId}',
    handler: patchOneProposal,
  },
  { method: 'POST', path: '/v1/imports/{importId}/accept-remaining', handler: postAcceptRemaining },
  { method: 'POST', path: '/v1/imports/{importId}/confirm', handler: postConfirm },
  // --- T020: reminder proposals (reminder-proposals, reminder-proposals/{reminderProposalId}) --------------------
  ...reminderProposalRoutes,
];

registerImportRoutes();
initRateLimitDeps();

export const handler = withPlatform(httpRouter(routes));
