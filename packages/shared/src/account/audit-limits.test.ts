// Tests of the 002 audit actions and limits [FR-194] [NFR-014] [NFR-011].
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, AuditAction, isAuditAction } from '../identity/audit-actions.ts';
import { AccountAuditAction } from './audit-actions.ts';
import { ACCOUNT_LIMITS, ACCOUNT_RATE_SCOPES } from './limits.ts';

describe('[FR-194] [NFR-014] audit actions of 002', () => {
  it('[NFR-014] there are 26 account actions, all unique and merged into the audit union', () => {
    const values = Object.values(AccountAuditAction);
    expect(values).toHaveLength(26);
    expect(new Set(values).size).toBe(26);
    for (const v of values) expect(isAuditAction(v)).toBe(true);
    expect(AUDIT_ACTIONS).toContain(AuditAction.SIGNIN_SUCCESS);
    expect(AUDIT_ACTIONS).toHaveLength(26 + 14 + 2 + 4 + 6);
  });
});

describe('[NFR-011] rate limits of 002 (CL-23)', () => {
  it('[NFR-011] matches the windows of the spec', () => {
    expect(ACCOUNT_LIMITS.emailChange).toEqual({ limit: 5, windowSec: 3600 });
    expect(ACCOUNT_LIMITS.emailVerify).toEqual({ limit: 5, windowSec: 900 });
    expect(ACCOUNT_LIMITS.deletion).toEqual({ limit: 5, windowSec: 900 });
    expect(ACCOUNT_LIMITS.acceptances).toEqual({ limit: 10, windowSec: 900 });
    expect(ACCOUNT_LIMITS.preferences).toEqual({ limit: 30, windowSec: 900 });
    expect(ACCOUNT_LIMITS.adminSearch).toEqual({ limit: 60, windowSec: 3600 });
    expect(ACCOUNT_LIMITS.adminWrite).toEqual({ limit: 60, windowSec: 3600 });
    expect(ACCOUNT_LIMITS.adminRead).toEqual({ limit: 600, windowSec: 3600 });
    expect(Object.keys(ACCOUNT_RATE_SCOPES)).toEqual(Object.keys(ACCOUNT_LIMITS));
  });
});
