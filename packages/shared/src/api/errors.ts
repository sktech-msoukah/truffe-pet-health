// 008 additions to the error model (contract `ApiError.details`, `ValidationIssue.code`) [FR-148] [FR-149] [FR-196]
// [FR-197] [FR-211] [FR-212]. No new error code: `LIMIT_REACHED`, `NOT_FOUND`, `RESOURCE_READ_ONLY`, `VERSION_CONFLICT`.
import { z } from 'zod';
import { IMPORT_LIMIT_NAMES } from '../imports/limits.ts';
import { FEEDBACK_PAGE_REFUSAL_REASONS } from '../feedback/limits.ts';
import { IMPORT_READ_ONLY_REASONS } from '../errors.ts';
import { LocalDateSchema } from './pets.ts';

/** `LIMIT_REACHED.details.limit` values: the 007 names plus the AI spend cap pause (CL-04). */
export const LIMIT_REACHED_LIMITS = [...IMPORT_LIMIT_NAMES, 'ai_spend_cap', 'trips'] as const;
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

/** `RESOURCE_READ_ONLY` `details.reason` values added by 009 (rules administration, CL-17 to CL-22). */
export const RULES_ERROR_REASONS = [
  'draft_exists',
  'draft_not_found',
  'version_published',
  'run_required',
  'engine_incompatible',
  'not_in_force',
] as const;
export const RulesErrorReasonSchema = z.enum(RULES_ERROR_REASONS);

/** `ValidationIssue.code` values added by 009 (`out_of_bounds` and `no_changes` are 008 codes, reused). */
export const RULES_ISSUE_CODES = [
  'out_of_range',
  'out_of_bounds',
  'unknown_rule',
  'missing_rule',
  'unknown_country',
  'missing_zone',
  'invalid_zone',
  'missing_translation',
  'invalid_characters',
  'invalid_link',
  'date_order',
  'not_verified',
  'justification_required',
  'no_changes',
] as const;
export type RulesIssueCode = (typeof RULES_ISSUE_CODES)[number];

/** `RESOURCE_READ_ONLY` `details.reason` values added by 010 (`proposals` holds the current ones on the second). */
export const TRAVEL_ERROR_REASONS = ['trip_past', 'proposal_outdated'] as const;
export const TravelErrorReasonSchema = z.enum(TRAVEL_ERROR_REASONS);

/** `ValidationIssue.code` values added by 010 (`out_of_range`, `invalid_zone`, `invalid_characters`, `no_changes` reused). */
export const TRAVEL_ISSUE_CODES = [
  'entry_time_required',
  'nonexistent_local_time',
  'date_in_past',
  'out_of_range',
  'date_order',
  'invalid_zone',
  'invalid_offset',
  'duplicate_id',
  'no_changes',
  'invalid_characters',
] as const;
export type TravelIssueCode = (typeof TRAVEL_ISSUE_CODES)[number];

/** `SERVICE_UNAVAILABLE` `details.reason` values added by 011 (CL-08, CL-26). */
export const PLATFORM_ERROR_REASONS = [
  'summary_too_large',
  'rate_limit_store_unavailable',
] as const;
export const PlatformErrorReasonSchema = z.enum(PLATFORM_ERROR_REASONS);

/** Every `details.reason` valid for the 007 to 011 routes. */
export const ApiErrorReasonSchema = z.enum([
  ...new Set([
    ...IMPORT_READ_ONLY_REASONS,
    ...GOVERNANCE_ERROR_REASONS,
    ...RULES_ERROR_REASONS,
    ...TRAVEL_ERROR_REASONS,
    ...PLATFORM_ERROR_REASONS,
  ]),
] as [string, ...string[]]);
