// Lambda `truffe-pet-health-<env>-api-platform` [PLT-04] [PFR-013] [PFR-015].
// Routes (contracts/openapi.yaml): GET /v1/health (public) and GET /v1/platform/whoami (JWT).
// `withPlatform` adds Tracer, Metrics, logger context, correlation id and the error handler around the router;
// each route adds its own auth context and validation (`route`).
import { getHealth } from './health.ts';
import { withPlatform } from './middleware/index.ts';
import { httpRouter, type HttpRoute } from './router.ts';
import { getWhoAmI } from './whoami.ts';

export const HEALTH_PATH = '/v1/health';
export const WHOAMI_PATH = '/v1/platform/whoami';

export const routes: HttpRoute[] = [
  { method: 'GET', path: HEALTH_PATH, handler: getHealth },
  { method: 'GET', path: WHOAMI_PATH, handler: getWhoAmI },
];

export const handler = withPlatform(httpRouter(routes));
