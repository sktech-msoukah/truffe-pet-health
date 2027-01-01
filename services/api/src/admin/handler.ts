// Lambda `truffe-pet-health-<env>-api-admin` [US-007] [US-065] [US-066] [FR-190] [NFR-009] [NFR-011].
// The 12 routes of contracts/openapi.yaml (002), the 2 AI configuration routes (008) and GET /v1/admin/metrics (011) behind one `withPlatform` router. Every route declares `staff: { roles }`
// (CL-16): a caller without the role gets 404 (never 403), see the staff guard.
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { getAiConfig, putAiConfig } from './ai-config.ts';
import { getAdminMetrics } from './metrics.ts';
import { getAuditLog } from './audit-log.ts';
import { getAdminMe } from './me.ts';
import { putRoles } from './roles.ts';
import {
  getUser,
  postDeletion,
  postDisable,
  postEnable,
  postMfaReset,
  postQuotaReset,
  postResendVerification,
  postSearch,
  postSuppressionClear,
} from './users.ts';

initRateLimitDeps();

export const ADMIN_ME_PATH = '/v1/admin/me';
export const USER_SEARCH_PATH = '/v1/admin/users/search';
export const USER_PATH = '/v1/admin/users/{userId}';
export const AUDIT_PATH = '/v1/admin/audit';
export const AI_CONFIG_PATH = '/v1/admin/ai-config';
export const METRICS_PATH = '/v1/admin/metrics';

export const routes: HttpRoute[] = [
  { method: 'GET', path: ADMIN_ME_PATH, handler: getAdminMe },
  { method: 'POST', path: USER_SEARCH_PATH, handler: postSearch },
  { method: 'GET', path: USER_PATH, handler: getUser },
  { method: 'POST', path: `${USER_PATH}/disable`, handler: postDisable },
  { method: 'POST', path: `${USER_PATH}/enable`, handler: postEnable },
  { method: 'POST', path: `${USER_PATH}/resend-verification`, handler: postResendVerification },
  { method: 'POST', path: `${USER_PATH}/quota-reset`, handler: postQuotaReset },
  { method: 'POST', path: `${USER_PATH}/suppression-clear`, handler: postSuppressionClear },
  { method: 'POST', path: `${USER_PATH}/mfa-reset`, handler: postMfaReset },
  { method: 'POST', path: `${USER_PATH}/deletion`, handler: postDeletion },
  { method: 'PUT', path: `${USER_PATH}/roles`, handler: putRoles },
  { method: 'GET', path: AUDIT_PATH, handler: getAuditLog },
  { method: 'GET', path: AI_CONFIG_PATH, handler: getAiConfig },
  { method: 'PUT', path: AI_CONFIG_PATH, handler: putAiConfig },
  { method: 'GET', path: METRICS_PATH, handler: getAdminMetrics },
];

export const handler = withPlatform(httpRouter(routes));
