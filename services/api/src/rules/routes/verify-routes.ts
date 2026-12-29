// Registration point of T023 (mark rules verified). `handler.ts` spreads `verifyRoutes` into the route table, so
// `handler.ts` never changes.
import type { HttpRoute } from '../../platform/router.ts';
import { RULES_VERIFICATIONS_PATH } from '../paths.ts';
import { postRulesVerification } from './verify.ts';

export const verifyRoutes: HttpRoute[] = [
  { method: 'POST', path: RULES_VERIFICATIONS_PATH, handler: postRulesVerification },
];
