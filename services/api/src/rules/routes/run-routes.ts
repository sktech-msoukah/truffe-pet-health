// Route table of T022 (reference case runs and publication); `handler.ts` spreads `runRoutes` into the router.
import type { HttpRoute } from '../../platform/router.ts';
import { RULES_PUBLISH_PATH, RULES_RUNS_PATH } from '../paths.ts';
import { publishRulesDraft } from './publish.ts';
import { runReferenceCasesRoute } from './run.ts';

export const runRoutes: HttpRoute[] = [
  { method: 'POST', path: RULES_RUNS_PATH, handler: runReferenceCasesRoute },
  { method: 'POST', path: RULES_PUBLISH_PATH, handler: publishRulesDraft },
];
