// Lambda `truffe-pet-health-<env>-api-feedback` [US-072] [FR-211] [FR-212] [NFR-010] [NFR-011] [NFR-013] [NFR-014]. The 5
// routes of specs/008-ai-governance-feedback/contracts/openapi.yaml behind one `withPlatform` router:
//   POST /v1/feedback                                          create (any signed-in user; Idempotency-Key)   T014
//   GET  /v1/admin/feedback                                    inbox (support, admin, rules-editor)           T015
//   GET  /v1/admin/feedback/{userId}/{feedbackId}              detail, audited `feedback.viewed`              T015
//   GET  /v1/admin/feedback/{userId}/{feedbackId}/page         60 s page URL (support only), audited          T015
//   POST /v1/admin/feedback/{userId}/{feedbackId}/resolve      resolve (support, admin; If-Match)             T015
// Staff routes declare `staff: { roles }` (404 for anyone else, CL-16). Logs: ids, categories and counts only, never the
// text, a field value, a key or a URL (NFR-021).
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { FEEDBACK_CREATE_IP_RATE_LIMIT, FEEDBACK_CREATE_SUB_RATE_LIMIT } from './rate-limits.ts';
import { postFeedback } from './routes/create.ts';
import { getOneFeedback } from './routes/get.ts';
import { getFeedbackList } from './routes/list.ts';
import { getFeedbackPage } from './routes/page.ts';
import { postResolveFeedback } from './routes/resolve.ts';

export { FEEDBACK_CREATE_IP_RATE_LIMIT, FEEDBACK_CREATE_SUB_RATE_LIMIT };

/** Explicit registration (`sideEffects: false` bundles never rely on a bare side-effect import). Marker asserted by check-bundles. */
export const registerFeedbackRoutes = (): string => 'feedback.routes-registered';

export const FEEDBACK_PATH = '/v1/admin/feedback';
export const FEEDBACK_ITEM_PATH = '/v1/admin/feedback/{userId}/{feedbackId}';

export const routes: HttpRoute[] = [
  { method: 'POST', path: '/v1/feedback', handler: postFeedback },
  { method: 'GET', path: FEEDBACK_PATH, handler: getFeedbackList },
  { method: 'GET', path: FEEDBACK_ITEM_PATH, handler: getOneFeedback },
  { method: 'GET', path: `${FEEDBACK_ITEM_PATH}/page`, handler: getFeedbackPage },
  { method: 'POST', path: `${FEEDBACK_ITEM_PATH}/resolve`, handler: postResolveFeedback },
];

registerFeedbackRoutes();
initRateLimitDeps();

export const handler = withPlatform(httpRouter(routes));
