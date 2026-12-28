// Views of the support inbox (CL-20): summary, detail, page permission state, `canResolve`, `canViewPage` [FR-212].
// Pure. The reporter's email is never part of a view (OQ-3); the text is plain text (the web renders it as such).
import {
  FeedbackDetailSchema,
  FeedbackSummarySchema,
  type FeedbackDetail,
  type FeedbackSummary,
  type PagePermission,
} from '@truffe-pet-health/shared/api/feedback';
import { feedbackTextPreview } from '@truffe-pet-health/shared/feedback/limits';
import type { PlainItem } from '../platform/ddb-errors.ts';
import { parseResponseBody } from '../platform/http.ts';
import { mayResolve } from './common.ts';
import { pageDecision } from './page-access.ts';
import { feedbackIdOfItem, subOfItem } from './repository.ts';

const rec = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/**
 * `none` (no permission given), `active` (with its end), `ended`. Resolving removes `pagePermissionUntil` (CL-22), so a
 * resolved report holds no end date: an extraction report reads as `ended` (the item does not keep whether the box was ticked).
 */
export function pagePermissionOf(item: PlainItem, now: Date): PagePermission {
  const until = typeof item.pagePermissionUntil === 'string' ? item.pagePermissionUntil : undefined;
  if (until !== undefined) {
    return item.status === 'open' && Date.parse(until) > now.getTime()
      ? { state: 'active', until }
      : { state: 'ended', until };
  }
  if (item.status === 'resolved' && item.category === 'extraction_problem') {
    return { state: 'ended' };
  }
  return { state: 'none' };
}

export function toSummary(item: PlainItem, now: Date): FeedbackSummary {
  return parseResponseBody(FeedbackSummarySchema, {
    userId: subOfItem(item),
    feedbackId: feedbackIdOfItem(item),
    category: item.category,
    status: item.status,
    createdAt: item.createdAt,
    ...(typeof item.resolvedAt === 'string' && { resolvedAt: item.resolvedAt }),
    textPreview: feedbackTextPreview(typeof item.text === 'string' ? item.text : ''),
    hasImportRef: rec(item.importRef) !== undefined,
    pagePermission: pagePermissionOf(item, now),
  });
}

export function toDetail(item: PlainItem, roles: readonly string[], now: Date): FeedbackDetail {
  const ref = rec(item.importRef);
  const context = rec(item.context);
  return parseResponseBody(FeedbackDetailSchema, {
    userId: subOfItem(item),
    feedbackId: feedbackIdOfItem(item),
    category: item.category,
    status: item.status,
    createdAt: item.createdAt,
    ...(typeof item.resolvedAt === 'string' && { resolvedAt: item.resolvedAt }),
    ...(typeof item.resolvedBy === 'string' && { resolvedBy: item.resolvedBy }),
    text: item.text,
    ...(typeof context?.screen === 'string' && { context: { screen: context.screen } }),
    ...(ref !== undefined && {
      importRef: {
        importId: ref.importId,
        proposalId: ref.proposalId,
        field: ref.field,
        page: ref.page,
      },
    }),
    pagePermission: pagePermissionOf(item, now),
    canResolve: item.status === 'open' && mayResolve(roles),
    canViewPage: pageDecision(item, roles, now) === 'allowed',
    version: Number(item.version),
  });
}
