// Route table of T021 (create, update and discard a draft). `handler.ts` spreads `draftRoutes` into the route table.
import type { HttpRoute } from '../../platform/router.ts';
import { RULES_DRAFT_PATH, RULES_DRAFTS_PATH } from '../paths.ts';
import { createRulesDraft } from './create-draft.ts';
import { discardRulesDraft } from './discard-draft.ts';
import { updateRulesDraft } from './update-draft.ts';

export const draftRoutes: HttpRoute[] = [
  { method: 'POST', path: RULES_DRAFTS_PATH, handler: createRulesDraft },
  { method: 'PUT', path: RULES_DRAFT_PATH, handler: updateRulesDraft },
  { method: 'DELETE', path: RULES_DRAFT_PATH, handler: discardRulesDraft },
];
