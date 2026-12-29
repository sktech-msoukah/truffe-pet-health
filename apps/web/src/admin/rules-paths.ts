// Routes of the back office rules area (009) [US-068] [US-069] [FR-200]. T030 (draft editor) and T031 (run and publish)
// register their routes under these paths in `AdminApp.tsx`; the overview and the version view already link to them.
export const RULES_BASE = '/admin/rules';
export const rulesVersionPath = (version: string): string =>
  `${RULES_BASE}/versions/${encodeURIComponent(version)}`;
/** Draft editor (T030); the run and publish screens (T031) live on the same page or under `<draft>/run`. */
export const rulesDraftPath = (version: string): string =>
  `${RULES_BASE}/drafts/${encodeURIComponent(version)}`;
/** The 008 inbox pre-filtered on the "Rule error" category. */
export const RULE_ERRORS_INBOX_PATH = '/admin/feedback?category=rule_error';
