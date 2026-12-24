// Notification centre, unread counter and unsubscribe of 004 [US-036] [US-037] [US-039] [FR-100] [FR-103]
// [FR-105]: TanStack Query hooks, plus the display helpers (title key to text, ISO params formatted before
// interpolation).
import {
  NotificationPageSchema,
  UnreadCountSchema,
  UnsubscribeResponseSchema,
  type MarkReadInput,
  type NotificationPage,
  type NotificationView,
} from '@truffe-pet-health/shared/api/notifications';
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
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { apiRequest } from './client.ts';

export const notificationKeys = {
  all: ['notifications'] as const,
  list: ['notifications', 'list'] as const,
  unread: ['notifications', 'unread'] as const,
};

/** The bell is fresh for 60 s; it refetches on focus, never on an interval (T026). */
export const UNREAD_STALE_MS = 60_000;

// ---------------------------------------------------------------------------
// Queries and mutations
// ---------------------------------------------------------------------------

/** Unread counter for the bell. Disabled until the user is signed in. */
export function useUnreadCount(enabled = true): UseQueryResult<{ unread: number }> {
  return useQuery({
    queryKey: notificationKeys.unread,
    queryFn: ({ signal }) =>
      apiRequest('/v1/notifications/unread-count', { schema: UnreadCountSchema, signal }),
    enabled,
    staleTime: UNREAD_STALE_MS,
    refetchOnWindowFocus: true,
  });
}

/** Notification centre, newest first, paginated by the signed cursor. */
export function useNotifications(
  limit?: number,
): UseInfiniteQueryResult<InfiniteData<NotificationPage, string | null>> {
  return useInfiniteQuery({
    queryKey: notificationKeys.list,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set('limit', String(limit));
      if (pageParam) query.set('cursor', pageParam);
      const qs = query.toString();
      return apiRequest(`/v1/notifications${qs ? `?${qs}` : ''}`, {
        schema: NotificationPageSchema,
        signal,
      });
    },
    getNextPageParam: (last) => last.nextCursor ?? null,
  });
}

/** Marks some ids or all notifications read; the counter in the answer replaces the cached one. */
export function useMarkNotificationsRead(): UseMutationResult<
  { unread: number },
  Error,
  MarkReadInput
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/notifications/read', { method: 'POST', body, schema: UnreadCountSchema }),
    onSuccess: (count) => {
      queryClient.setQueryData(notificationKeys.unread, count);
      void queryClient.invalidateQueries({ queryKey: notificationKeys.list });
    },
  });
}

/**
 * Public one-click unsubscribe (FR-103): no bearer, token in the query. The page reads the token from the URL
 * fragment and posts it on load (T026).
 */
export function useUnsubscribeEmails(): UseMutationResult<
  { status: 'unsubscribed' },
  Error,
  string
> {
  return useMutation({
    mutationFn: (token) =>
      apiRequest(`/v1/email/unsubscribe?${new URLSearchParams({ t: token }).toString()}`, {
        method: 'POST',
        anonymous: true,
        schema: UnsubscribeResponseSchema,
      }),
  });
}

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

/** 002 wrote `export-ready`; 004 types use `export_ready`. */
export function normalizeNotificationType(type: string): string {
  return type === 'export-ready' ? 'export_ready' : type;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** Formats the ISO date and instant params (account zone and language); other params pass through. */
export function formatNotificationParams(
  params: NotificationView['params'],
  formatDate: (input: string) => string,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(params)) {
    out[key] =
      typeof value === 'string' && (ISO_DATE.test(value) || ISO_INSTANT.test(value))
        ? formatDate(value)
        : value;
  }
  return out;
}

/** `titleKey` is a key of the `notifications` namespace; a `notifications.` prefix is tolerated. */
export function notificationKey(titleKey: string): string {
  return titleKey.replace(/^notifications[.:]/, '');
}

/** Fallback key for an unknown or missing title key (a newer type read by an older client). */
export const NOTIFICATION_FALLBACK_KEY = 'unknown';

/** Translates one notification title, formatting dates first. Never throws and never renders a raw key. */
export function useNotificationText(): (notification: NotificationView) => string {
  const { t, i18n } = useTranslation('notifications');
  const format = useUserFormat();
  return useCallback(
    (notification) => {
      const key = notificationKey(notification.titleKey);
      const resolved = i18n.exists(key, { ns: 'notifications' }) ? key : NOTIFICATION_FALLBACK_KEY;
      const params = formatNotificationParams(notification.params, (v) => {
        try {
          return format.formatDate(v);
        } catch {
          return v;
        }
      });
      return (t as unknown as (k: string, o: Record<string, unknown>) => string)(resolved, params);
    },
    [t, i18n, format],
  );
}
