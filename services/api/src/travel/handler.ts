// Lambda `truffe-pet-health-<env>-api-travel` [US-052] [US-053] [US-054] [FR-158] [FR-159] [FR-164] [FR-165] [NFR-010]
// [NFR-011]. Routes of specs/010-travel-readiness/contracts/openapi.yaml behind one `withPlatform` router. Every route is
// JWT + session guard + ownership (404 for another user's trip or pet, CL-27); staff have no travel route.
//   GET    /v1/travel/coverage                           coverage of a date            T014 routes/coverage.ts
//   POST   /v1/travel-checks                             quick check, stores nothing   T014 routes/quick-check.ts
//   GET    /v1/travel-plans                              list                          T015 routes/list.ts
//   POST   /v1/travel-plans                              create (Idempotency-Key)      T015 routes/create.ts
//   GET    /v1/travel-plans/{tripId}                     view, re-evaluates            T015 routes/get.ts
//   PUT    /v1/travel-plans/{tripId}                     update (If-Match)             T015 routes/update.ts
//   DELETE /v1/travel-plans/{tripId}                     delete (If-Match)             T015 routes/delete.ts
//   GET    /v1/travel-plans/{tripId}/results             results history               T015 routes/results.ts
//   POST   /v1/travel-plans/{tripId}/deadline-reminders  deadline reminders            T016 routes/deadline-reminders.ts
// Every route module exports a default `route(...)` handler (a platform handler `(event, context)`). Logs: ids and codes only.
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import {
  TRAVEL_CHECKS_PATH,
  TRAVEL_COVERAGE_PATH,
  TRAVEL_DEADLINE_REMINDERS_PATH,
  TRAVEL_PLANS_PATH,
  TRAVEL_PLAN_PATH,
  TRAVEL_RESULTS_PATH,
} from './paths.ts';
import coverage from './routes/coverage.ts';
import create from './routes/create.ts';
import deadlineReminders from './routes/deadline-reminders.ts';
import remove from './routes/delete.ts';
import get from './routes/get.ts';
import list from './routes/list.ts';
import quickCheck from './routes/quick-check.ts';
import results from './routes/results.ts';
import update from './routes/update.ts';

/** Explicit registration (`sideEffects: false` bundles never rely on a bare side-effect import). Marker asserted by check-bundles. */
export const registerTravelRoutes = (): string => 'travel.routes-registered';

export const routes: HttpRoute[] = [
  { method: 'GET', path: TRAVEL_COVERAGE_PATH, handler: coverage },
  { method: 'POST', path: TRAVEL_CHECKS_PATH, handler: quickCheck },
  { method: 'GET', path: TRAVEL_PLANS_PATH, handler: list },
  { method: 'POST', path: TRAVEL_PLANS_PATH, handler: create },
  { method: 'GET', path: TRAVEL_PLAN_PATH, handler: get },
  { method: 'PUT', path: TRAVEL_PLAN_PATH, handler: update },
  { method: 'DELETE', path: TRAVEL_PLAN_PATH, handler: remove },
  { method: 'GET', path: TRAVEL_RESULTS_PATH, handler: results },
  { method: 'POST', path: TRAVEL_DEADLINE_REMINDERS_PATH, handler: deadlineReminders },
];

registerTravelRoutes();
initRateLimitDeps();

export const handler = withPlatform(httpRouter(routes));
