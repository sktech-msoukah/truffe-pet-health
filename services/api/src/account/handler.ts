// Lambda `truffe-pet-health-<env>-api-account` [US-008] [US-009] [US-010] [US-011] [US-013] [US-014] [NFR-009] [NFR-011].
// The 10 routes of contracts/openapi.yaml (002) behind one `withPlatform` router (correlation id, no-store, error model).
// Each route carries its own schemas, rate limits and `allowPendingAcceptances` (exports, deletion, acceptances).
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { registerPreferencesListener } from '../reminders/listeners/preferences.ts'; // re-plan on timeZone / sendTime, digest on/off (plan D15)
import { postAcceptances } from './acceptances.ts';
import { postDeletion } from './deletion-route.ts';
import { postEmailChange, postEmailChangeVerify } from './email-change.ts';
import { getExportById, getExportDownload, getExports, postExport } from './exports.ts';
import { getPreferences, putPreferences } from './preferences.ts';

initRateLimitDeps();
registerPreferencesListener();

export const PREFERENCES_PATH = '/v1/me/preferences';
export const EMAIL_CHANGE_PATH = '/v1/me/email-change';
export const EMAIL_CHANGE_VERIFY_PATH = '/v1/me/email-change/verify';
export const EXPORTS_PATH = '/v1/me/exports';
export const EXPORT_PATH = '/v1/me/exports/{exportId}';
export const EXPORT_DOWNLOAD_PATH = '/v1/me/exports/{exportId}/download';
export const DELETION_PATH = '/v1/me/deletion';
export const ACCEPTANCES_PATH = '/v1/me/acceptances';

export const routes: HttpRoute[] = [
  { method: 'GET', path: PREFERENCES_PATH, handler: getPreferences },
  { method: 'PUT', path: PREFERENCES_PATH, handler: putPreferences },
  { method: 'POST', path: EMAIL_CHANGE_PATH, handler: postEmailChange },
  { method: 'POST', path: EMAIL_CHANGE_VERIFY_PATH, handler: postEmailChangeVerify },
  { method: 'POST', path: EXPORTS_PATH, handler: postExport },
  { method: 'GET', path: EXPORTS_PATH, handler: getExports },
  { method: 'GET', path: EXPORT_PATH, handler: getExportById },
  { method: 'GET', path: EXPORT_DOWNLOAD_PATH, handler: getExportDownload },
  { method: 'POST', path: DELETION_PATH, handler: postDeletion },
  { method: 'POST', path: ACCEPTANCES_PATH, handler: postAcceptances },
];

export const handler = withPlatform(httpRouter(routes));
