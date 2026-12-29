// Audit actions added by 008 (spec CL-11, CL-20, CL-21, CL-22) [FR-194] [FR-196] [FR-212] [NFR-014].
// Merged into `AuditAction` (identity/audit-actions.ts).
export const GovernanceAuditAction = {
  AI_CONFIG_UPDATED: 'ai_config.updated',
  FEEDBACK_VIEWED: 'feedback.viewed',
  FEEDBACK_PAGE_VIEWED: 'feedback.page_viewed',
  FEEDBACK_RESOLVED: 'feedback.resolved',
} as const;

export type GovernanceAuditAction =
  (typeof GovernanceAuditAction)[keyof typeof GovernanceAuditAction];

// Audit actions added by 009 (spec CL-26): target type `rules`, target id `<packId>/<version>` [FR-201] [FR-203]
// [FR-194] [NFR-014]. Merged into `AuditAction` (identity/audit-actions.ts).
export const RulesAuditAction = {
  RULES_DRAFT_CREATED: 'rules.draft_created',
  RULES_DRAFT_UPDATED: 'rules.draft_updated',
  RULES_DRAFT_DISCARDED: 'rules.draft_discarded',
  RULES_CASES_RUN: 'rules.cases_run',
  RULES_VERSION_PUBLISHED: 'rules.version_published',
  RULES_VERIFIED: 'rules.verified',
} as const;

export type RulesAuditAction = (typeof RulesAuditAction)[keyof typeof RulesAuditAction];
