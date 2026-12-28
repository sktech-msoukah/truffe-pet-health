import { describe, expect, it } from 'vitest';
import {
  ApiErrorReasonSchema,
  GOVERNANCE_ISSUE_CODES,
  LIMIT_REACHED_LIMITS,
  LimitReachedDetailsSchema,
} from './errors.ts';

describe('[FR-148] [FR-149] 008 error details', () => {
  it('[FR-149] ai_spend_cap is a limit alongside the 007 names', () => {
    expect(LIMIT_REACHED_LIMITS).toContain('ai_spend_cap');
    expect(LIMIT_REACHED_LIMITS).toContain('monthly_imports');
  });
  it('[FR-148] monthly_imports carries max, used and resetsOn', () => {
    expect(
      LimitReachedDetailsSchema.safeParse({
        limit: 'monthly_imports',
        max: 20,
        used: 20,
        resetsOn: '2027-01-01',
      }).success,
    ).toBe(true);
  });
  it('[FR-149] ai_spend_cap carries an optional resumesOn', () => {
    expect(
      LimitReachedDetailsSchema.safeParse({ limit: 'ai_spend_cap', resumesOn: '2027-01-01' })
        .success,
    ).toBe(true);
    expect(LimitReachedDetailsSchema.safeParse({ limit: 'ai_spend_cap' }).success).toBe(true);
  });
  it('[FR-212] page refusal reasons and the 007 reasons are valid reasons', () => {
    for (const r of [
      'no_page_permission',
      'page_permission_ended',
      'page_unavailable',
      'import_not_ready',
      'idempotency_key_reused',
      'pet_not_active',
    ])
      expect(ApiErrorReasonSchema.safeParse(r).success, r).toBe(true);
    expect(ApiErrorReasonSchema.safeParse('nope').success).toBe(false);
  });
  it('[FR-196] issue codes of the contract', () => {
    expect([...GOVERNANCE_ISSUE_CODES]).toEqual([
      'out_of_bounds',
      'model_not_approved',
      'unknown_model',
      'no_changes',
      'unknown_field',
      'too_many_files',
      'too_many_pages',
    ]);
  });
});
