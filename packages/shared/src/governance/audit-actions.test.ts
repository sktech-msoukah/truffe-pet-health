// [FR-201] [FR-203] [FR-194] [NFR-014] 009 audit actions (CL-26).
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '../identity/audit-actions.ts';
import { RulesAuditAction } from './audit-actions.ts';

describe('[FR-201] rules audit actions', () => {
  it('[FR-201] the 6 rules actions exist and are merged into AuditAction', () => {
    expect(Object.values(RulesAuditAction)).toEqual([
      'rules.draft_created',
      'rules.draft_updated',
      'rules.draft_discarded',
      'rules.cases_run',
      'rules.version_published',
      'rules.verified',
    ]);
    for (const a of Object.values(RulesAuditAction)) expect(AUDIT_ACTIONS).toContain(a);
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
  });
});
