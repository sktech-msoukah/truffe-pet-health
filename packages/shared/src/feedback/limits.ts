// Limits, categories, text rules and rate scopes of feedback and support inbox (spec 008 CL-17 to CL-22)
// [FR-211] [FR-212] [NFR-020]. Pure TypeScript (no Node API).
import type { RateLimit } from '../identity/limits.ts';

const HOUR = 3600;

export const FEEDBACK_CATEGORIES = [
  'bug',
  'idea',
  'rule_error',
  'other',
  'extraction_problem',
] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

/** Categories a user can pick without an import reference. */
export const FEEDBACK_GENERAL_CATEGORIES = ['bug', 'idea', 'rule_error', 'other'] as const;

export const FEEDBACK_STATUSES = ['open', 'resolved'] as const;

export const FEEDBACK_LIMITS = {
  textMin: 1,
  textMax: 2000,
  previewMax: 120,
  /** Page permission lifetime from creation (until resolve at the latest). */
  permissionDays: 30,
  /** Retention after resolution. */
  retentionDays: 365,
  listDefault: 20,
  listMax: 50,
  cursorMax: 1024,
  /** Presigned page URL lifetime. */
  pageUrlSeconds: 60,
} as const;

export const FEEDBACK_PERMISSION_MS = FEEDBACK_LIMITS.permissionDays * 86_400_000;

/** Route pattern of `context.screen`: never an id or a query string. */
export const FEEDBACK_SCREEN_PATTERN = /^\/[a-z0-9/:_-]{1,120}$/;

/** `importRef.field`: a proposal field name. */
export const FEEDBACK_FIELD_PATTERN = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/;

export const FEEDBACK_RATE_SCOPES = {
  createSub: 'feedback-create-sub',
  createIp: 'feedback-create-ip',
} as const;

export const FEEDBACK_RATE_LIMITS = {
  createSub: { limit: 10, windowSec: HOUR },
  createIp: { limit: 30, windowSec: HOUR },
} as const satisfies Record<string, RateLimit>;

export const ADMIN_AI_CONFIG_RATE_SCOPE = 'admin-ai-config-sub';
export const ADMIN_AI_CONFIG_RATE_LIMIT = {
  limit: 30,
  windowSec: HOUR,
} as const satisfies RateLimit;

/** Reasons of the page route 404 (`details.reason`). */
export const FEEDBACK_PAGE_REFUSAL_REASONS = [
  'no_page_permission',
  'page_permission_ended',
  'page_unavailable',
] as const;

export function countCodePoints(value: string): number {
  let n = 0;
  for (const _ of value) n += 1;
  return n;
}

/**
 * Normalises user free text: CRLF and CR become LF, control characters other than LF and TAB are removed (NUL
 * included), lone surrogates become U+FFFD (well-formed string), every format character (`\p{Cf}`: bidi overrides and
 * isolates, zero-width space, BOM...) is removed except ZWJ (U+200D, needed by emoji sequences), then the text is
 * trimmed. Length rules apply to the result (code points, not UTF-16 units).
 */
export function sanitiseFeedbackText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}]/gu, (c) => (c === '\n' || c === '\t' ? c : ''))
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/\p{Cf}/gu, (c) => (c === '\u200D' ? c : ''))
    .trim();
}

/** First 120 code points. */
export function feedbackTextPreview(text: string): string {
  return Array.from(text).slice(0, FEEDBACK_LIMITS.previewMax).join('');
}
