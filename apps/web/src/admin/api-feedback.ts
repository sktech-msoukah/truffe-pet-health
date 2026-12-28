// Back office feedback inbox data layer of 008 (D15) [US-072] [FR-212]: list with cursor, detail, source page URL
// (in memory only, 60 s, never stored) and resolve with `If-Match`. Roles: list and detail for support, admin and
// rules-editor; page for support; resolve for support and admin (the server decides, the client shows its answer).
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  FeedbackDetailSchema,
  FeedbackPageSchema,
  FeedbackPageUrlSchema,
  type FeedbackDetail,
  type FeedbackPage,
  type FeedbackPageUrl,
} from '@truffe-pet-health/shared/api/feedback';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { ApiClientError, apiRequest } from '../api/client.ts';
import type { FeedbackCategory } from '@truffe-pet-health/shared/feedback/limits';

export type { FeedbackDetail, FeedbackPage, FeedbackPageUrl };

export interface FeedbackFilter {
  status: 'open' | 'resolved';
  category?: FeedbackCategory;
  limit?: number;
}

export const feedbackKeys = {
  all: ['admin', 'feedback'] as const,
  list: (filter: FeedbackFilter) => ['admin', 'feedback', 'list', filter] as const,
  detail: (userId: string, feedbackId: string) =>
    ['admin', 'feedback', 'detail', userId, feedbackId] as const,
  page: (userId: string, feedbackId: string) =>
    ['admin', 'feedback', 'page', userId, feedbackId] as const,
};

const itemPath = (userId: string, feedbackId: string): string =>
  `/v1/admin/feedback/${encodeURIComponent(userId)}/${encodeURIComponent(feedbackId)}`;

export function feedbackListSearch(filter: FeedbackFilter, cursor?: string): string {
  const q = new URLSearchParams({ status: filter.status });
  if (filter.category) q.set('category', filter.category);
  if (filter.limit) q.set('limit', String(filter.limit));
  if (cursor) q.set('cursor', cursor);
  return `?${q.toString()}`;
}

export function fetchFeedbackList(
  filter: FeedbackFilter,
  cursor?: string,
  signal?: AbortSignal,
): Promise<FeedbackPage> {
  return apiRequest(`/v1/admin/feedback${feedbackListSearch(filter, cursor)}`, {
    schema: FeedbackPageSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchFeedback(
  userId: string,
  feedbackId: string,
  signal?: AbortSignal,
): Promise<FeedbackDetail> {
  return apiRequest(itemPath(userId, feedbackId), {
    schema: FeedbackDetailSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchFeedbackPageUrl(
  userId: string,
  feedbackId: string,
  signal?: AbortSignal,
): Promise<FeedbackPageUrl> {
  return apiRequest(`${itemPath(userId, feedbackId)}/page`, {
    schema: FeedbackPageUrlSchema,
    ...(signal ? { signal } : {}),
  });
}

export function resolveFeedback(
  userId: string,
  feedbackId: string,
  version: number,
): Promise<FeedbackDetail> {
  return apiRequest(`${itemPath(userId, feedbackId)}/resolve`, {
    method: 'POST',
    headers: { 'if-match': etagOf(version) },
    schema: FeedbackDetailSchema,
  });
}

/** The current item carried by a 409 `VERSION_CONFLICT`, or `undefined` for any other error. */
export function feedbackConflict(error: unknown): FeedbackDetail | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 409) return undefined;
  if (error.code !== 'VERSION_CONFLICT') return undefined;
  const parsed = FeedbackDetailSchema.safeParse(error.details?.current);
  return parsed.success ? parsed.data : undefined;
}

/** `details.reason` of a 404 on the page route: `no_page_permission`, `page_permission_ended`, `page_unavailable` (wire snake_case; i18n keys under errors are camelCase). */
export function feedbackPageRefusal(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 404) return undefined;
  const reason = error.details?.reason;
  return typeof reason === 'string' ? reason : undefined;
}

export function useFeedbackList(
  filter: FeedbackFilter,
  enabled = true,
): UseInfiniteQueryResult<InfiniteData<FeedbackPage, string | undefined>> {
  return useInfiniteQuery({
    queryKey: feedbackKeys.list(filter),
    queryFn: ({ pageParam, signal }) => fetchFeedbackList(filter, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor,
    enabled,
  });
}

export function useFeedbackDetail(
  userId: string | undefined,
  feedbackId: string | undefined,
): UseQueryResult<FeedbackDetail> {
  return useQuery({
    queryKey: feedbackKeys.detail(userId ?? '', feedbackId ?? ''),
    queryFn: ({ signal }) => fetchFeedback(userId ?? '', feedbackId ?? '', signal),
    enabled: userId !== undefined && feedbackId !== undefined,
    retry: false,
  });
}

/**
 * Fetches the source page URL only on demand (`enabled` false until "View page"). The URL lives in the query cache
 * (memory), `gcTime` 0 and `staleTime` 0: it is never reused, never stored, and an error is not retried.
 */
export function useFeedbackPageUrl(
  userId: string | undefined,
  feedbackId: string | undefined,
  enabled: boolean,
): UseQueryResult<FeedbackPageUrl> {
  return useQuery({
    queryKey: feedbackKeys.page(userId ?? '', feedbackId ?? ''),
    queryFn: ({ signal }) => fetchFeedbackPageUrl(userId ?? '', feedbackId ?? '', signal),
    enabled: enabled && userId !== undefined && feedbackId !== undefined,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export function useResolveFeedback(): UseMutationResult<
  FeedbackDetail,
  Error,
  { userId: string; feedbackId: string; version: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, feedbackId, version }) => resolveFeedback(userId, feedbackId, version),
    onSuccess: (detail) => {
      queryClient.setQueryData(feedbackKeys.detail(detail.userId, detail.feedbackId), detail);
      queryClient.removeQueries({ queryKey: feedbackKeys.page(detail.userId, detail.feedbackId) });
      void queryClient.invalidateQueries({ queryKey: [...feedbackKeys.all, 'list'] });
    },
    onError: (error, { userId, feedbackId }) => {
      const current = feedbackConflict(error);
      if (current) queryClient.setQueryData(feedbackKeys.detail(userId, feedbackId), current);
    },
  });
}

export type { FeedbackCategory };
