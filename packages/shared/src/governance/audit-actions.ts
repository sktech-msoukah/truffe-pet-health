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
