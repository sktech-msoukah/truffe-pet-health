// 008 additions to the error model (contract `ApiError.details`, `ValidationIssue.code`) [FR-148] [FR-149] [FR-196]
// [FR-197] [FR-211] [FR-212]. No new error code: `LIMIT_REACHED`, `NOT_FOUND`, `RESOURCE_READ_ONLY`, `VERSION_CONFLICT`.
import { z } from 'zod';
import { IMPORT_LIMIT_NAMES } from '../imports/limits.ts';
import { FEEDBACK_PAGE_REFUSAL_REASONS } from '../feedback/limits.ts';
import { IMPORT_READ_ONLY_REASONS } from '../errors.ts';
import { LocalDateSchema } from './pets.ts';

/** `LIMIT_REACHED.details.limit` values: the 007 names plus the AI spend cap pause (CL-04). */
export const LIMIT_REACHED_LIMITS = [...IMPORT_LIMIT_NAMES, 'ai_spend_cap'] as const;
export type LimitReachedLimit = (typeof LIMIT_REACHED_LIMITS)[number];

/** `details.reason` values added by 008. */
export const GOVERNANCE_ERROR_REASONS = [
  ...FEEDBACK_PAGE_REFUSAL_REASONS,
  'import_not_ready',
  'idempotency_key_reused',
] as const;
export const GovernanceErrorReasonSchema = z.enum(GOVERNANCE_ERROR_REASONS);

/** `ValidationIssue.code` values added by 008 (`too_many_files` and `too_many_pages` are 007 codes with `params.max`). */
export const GOVERNANCE_ISSUE_CODES = [
  'out_of_bounds',
  'model_not_approved',
  'unknown_model',
  'no_changes',
  'unknown_field',
  'too_many_files',
  'too_many_pages',
] as const;
export type GovernanceIssueCode = (typeof GOVERNANCE_ISSUE_CODES)[number];

/** Details of a `LIMIT_REACHED` answer: `max`, `used`, `resetsOn` (monthly_imports), `resumesOn` (ai_spend_cap). */
export const LimitReachedDetailsSchema = z.object({
  limit: z.enum(LIMIT_REACHED_LIMITS),
  max: z.number().int().min(1).optional(),
  used: z.number().int().min(0).optional(),
  resetsOn: LocalDateSchema.optional(),
  resumesOn: LocalDateSchema.optional(),
});
export type LimitReachedDetails = z.infer<typeof LimitReachedDetailsSchema>;

/** Every `details.reason` valid for the 007 and 008 routes. */
export const ApiErrorReasonSchema = z.enum([
  ...IMPORT_READ_ONLY_REASONS,
  ...GOVERNANCE_ERROR_REASONS,
]);
