// Lambda `truffe-pet-health-<env>-api-reminders` [FR-083] [FR-100] [FR-103] [NFR-010] [NFR-011].
// The 19 routes of contracts/openapi.yaml (004) plus GET /v1/dashboard (005) behind one `withPlatform` router (correlation id, no-store, error model):
// calendar (3), reminder series (5), occurrences (7), notification centre (3) and the PUBLIC `POST /v1/email/unsubscribe`.
// Every route is authenticated (JWT claims + session guard) except the unsubscribe, which is public with a per-IP limit.
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import {
  getUnreadCount,
  listNotifications,
  markNotificationsRead,
} from '../notifications/centre.ts';
import { unsubscribe } from '../notifications/unsubscribe.ts';
import { CALENDAR_ROUTES } from './calendar.ts';
import { DASHBOARD_ROUTES } from './dashboard.ts';
import { occurrenceRoutes } from './routes/occurrence-routes.ts';
import { seriesRoutes } from './routes/series-routes.ts';

initRateLimitDeps();

export const routes: HttpRoute[] = [
  ...CALENDAR_ROUTES,
  ...DASHBOARD_ROUTES,
  ...seriesRoutes,
  ...occurrenceRoutes,
  { method: 'GET', path: '/v1/notifications', handler: listNotifications },
  { method: 'GET', path: '/v1/notifications/unread-count', handler: getUnreadCount },
  { method: 'POST', path: '/v1/notifications/read', handler: markNotificationsRead },
  { method: 'POST', path: '/v1/email/unsubscribe', handler: unsubscribe },
];

export const handler = withPlatform(httpRouter(routes));
