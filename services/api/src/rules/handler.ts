// Lambda `truffe-pet-health-<env>-api-rules` [US-051] [US-055] [US-068] [US-069] [FR-168] [FR-200] [FR-202] [NFR-010]
// [NFR-011] [NFR-013] [NFR-014]. Routes of specs/009-rabies-rules-engine/contracts/openapi.yaml behind one `withPlatform`
// router:
//   GET  /v1/public/rules                                     public rules (no authorizer, cached 300 s)     T020
//   GET  /v1/admin/rules                                      overview (rules-editor, admin)                 T020
//   GET  /v1/admin/rules/versions/{version}                   one version (rules-editor, admin)              T020
//   POST /v1/admin/rules/drafts, PUT|DELETE .../drafts/{version}   draft create, update, discard             T021 (draft-routes.ts)
//   POST .../drafts/{version}/runs, POST .../drafts/{version}/publish   cases run, publication             T022 (run-routes.ts)
//   POST /v1/admin/rules/versions/{version}/verifications     mark rules verified                            T023 (verify-routes.ts)
// Admin routes declare `staff: { roles }` (404 for anyone else, `support` included, CL-25). Logs: version ids, counts and
// error classes only; never content, an editor name, a justification or a source (NFR-021).
import { initRateLimitDeps } from '../platform/rate-limit-deps.ts';
import { withPlatform } from '../platform/middleware/index.ts';
import { httpRouter, type HttpRoute } from '../platform/router.ts';
import { PUBLIC_RULES_PATH, RULES_PATH, RULES_VERSION_PATH } from './paths.ts';
import { draftRoutes } from './routes/draft-routes.ts';
import { getRulesVersion } from './routes/get-version.ts';
import { getRulesOverview } from './routes/overview.ts';
import { getPublicRules } from './routes/public.ts';
import { runRoutes } from './routes/run-routes.ts';
import { verifyRoutes } from './routes/verify-routes.ts';

/** Explicit registration (`sideEffects: false` bundles never rely on a bare side-effect import). Marker asserted by check-bundles. */
export const registerRulesRoutes = (): string => 'rules.routes-registered';

export const readRoutes: HttpRoute[] = [
  { method: 'GET', path: PUBLIC_RULES_PATH, handler: getPublicRules },
  { method: 'GET', path: RULES_PATH, handler: getRulesOverview },
  { method: 'GET', path: RULES_VERSION_PATH, handler: getRulesVersion },
];

export const routes: HttpRoute[] = [...readRoutes, ...draftRoutes, ...runRoutes, ...verifyRoutes];

registerRulesRoutes();
initRateLimitDeps();

export const handler = withPlatform(httpRouter(routes));
