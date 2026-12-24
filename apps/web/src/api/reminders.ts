// Reminders, occurrences and calendar data layer of 004 [US-031] [US-032] [US-033] [US-034] [US-035]
// [FR-083] [FR-086] [FR-090] [FR-093] [FR-094] [FR-095] [FR-096] [FR-097]: TanStack Query hooks for every route of
// the contract, `If-Match` from the cached resource version, one `Idempotency-Key` per form submission (reused on
// retry), and the mapping of the 409 / 4xx wire codes to UI states. Same shape as the pets layer of 003.
import {
  CalendarFilterSchema,
  CalendarResponseSchema,
  DoneResultSchema,
  OccurrenceActionResultSchema,
  OccurrenceDetailSchema,
  ReminderListSchema,
  ReminderSeriesDetailSchema,
  type ReminderDeletingSchema,
  type CalendarFilter,
  type CalendarFilterInput,
  type CalendarResponse,
  type DoneInput,
  type DoneResult,
  type OccurrenceActionResult,
  type OccurrenceDetail,
  type OccurrenceEdit,
  type ReminderCategoryValue,
  type ReminderCreateInput,
  type ReminderSeriesDetail,
  type RescheduleInput,
  type SkipInput,
  type SnoozeInput,
} from '@truffe-pet-health/shared/api/reminders';
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { type z } from 'zod';
import { ApiClientError, apiRequest } from './client.ts';

type ReminderList = z.infer<typeof ReminderListSchema>;
type ReminderDeleting = z.infer<typeof ReminderDeletingSchema>;

export type ReminderListState = 'active' | 'ended' | 'cancelled' | 'all';

export interface CalendarRange {
  /** Inclusive local dates `YYYY-MM-DD`, at most 92 days apart. */
  from: string;
  to: string;
  petIds?: readonly string[];
  categories?: readonly ReminderCategoryValue[];
}

export const reminderKeys = {
  all: ['reminders'] as const,
  list: (petId?: string, state: ReminderListState = 'active') =>
    ['reminders', 'list', petId ?? null, state] as const,
  series: (seriesId: string) => ['reminders', 'series', seriesId] as const,
  occurrence: (occurrenceId: string) => ['reminders', 'occurrence', occurrenceId] as const,
  calendarAll: ['calendar'] as const,
  calendar: (range: CalendarRange) =>
    [
      'calendar',
      'range',
      range.from,
      range.to,
      range.petIds ? [...range.petIds] : null,
      range.categories ? [...range.categories] : null,
    ] as const,
  filter: ['calendar', 'filter'] as const,
};

const seriesPath = (seriesId: string): string => `/v1/reminders/${encodeURIComponent(seriesId)}`;
const occurrencePath = (id: string): string => `/v1/occurrences/${encodeURIComponent(id)}`;

// ---------------------------------------------------------------------------
// Idempotency key: one per form submission, reused by every retry of it
// ---------------------------------------------------------------------------

/** `Idempotency-Key` matching the 004 contract `^[A-Za-z0-9_-]{16,64}$` (a UUID is 36 characters). */
export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * Holds the key of the submission in progress. `current()` returns the same key until `renew()`
 * (call it after a success, or when the user edits the form into a different request).
 */
export function useIdempotencyKey(): { current: () => string; renew: () => void } {
  const ref = useRef<string | null>(null);
  const current = useCallback((): string => {
    ref.current ??= newIdempotencyKey();
    return ref.current;
  }, []);
  const renew = useCallback((): void => {
    ref.current = null;
  }, []);
  return { current, renew };
}

// ---------------------------------------------------------------------------
// Error to UI state mapping (by wire code)
// ---------------------------------------------------------------------------

/** `details.reason` of RESOURCE_READ_ONLY in the contract. */
export type ReadOnlyReason = 'pet_not_active' | 'occurrence_closed' | 'occurrence_not_current';

export type ReminderErrorState =
  | { kind: 'version_conflict'; current?: unknown }
  | { kind: 'read_only'; reason?: ReadOnlyReason }
  | { kind: 'validation'; issues: { path: string; code: string }[] }
  | { kind: 'not_found' }
  | { kind: 'rate_limited' }
  | { kind: 'unavailable' }
  | { kind: 'other'; messageKey: string };

const READ_ONLY_REASONS: readonly string[] = [
  'pet_not_active',
  'occurrence_closed',
  'occurrence_not_current',
];

function issuesOf(details: Record<string, unknown> | undefined): { path: string; code: string }[] {
  const raw = details?.issues;
  if (!Array.isArray(raw)) return [];
  const out: { path: string; code: string }[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { path, code } = item as { path?: unknown; code?: unknown };
    if (typeof code !== 'string') continue;
    out.push({
      path: Array.isArray(path) ? path.join('.') : typeof path === 'string' ? path : '',
      code,
    });
  }
  return out;
}

/** Maps an API failure to the UI state the screens render ("changed elsewhere, reload", read-only, field issues). */
export function reminderErrorState(error: unknown): ReminderErrorState {
  if (!(error instanceof ApiClientError)) return { kind: 'other', messageKey: 'unknown' };
  switch (error.code) {
    case 'VERSION_CONFLICT':
      return error.details?.current === undefined
        ? { kind: 'version_conflict' }
        : { kind: 'version_conflict', current: error.details.current };
    case 'RESOURCE_READ_ONLY': {
      const reason = error.details?.reason;
      return typeof reason === 'string' && READ_ONLY_REASONS.includes(reason)
        ? { kind: 'read_only', reason: reason as ReadOnlyReason }
        : { kind: 'read_only' };
    }
    case 'VALIDATION_FAILED':
      return { kind: 'validation', issues: issuesOf(error.details) };
    case 'RATE_LIMITED':
      return { kind: 'rate_limited' };
    default:
      if (error.status === 404) return { kind: 'not_found' };
      if (error.status === 503) return { kind: 'unavailable' };
      return { kind: 'other', messageKey: error.messageKey };
  }
}

// ---------------------------------------------------------------------------
// Cache helpers
// ---------------------------------------------------------------------------

/** After any change the calendar and the series lists may differ: refetch them. */
function invalidateViews(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: reminderKeys.calendarAll });
  void queryClient.invalidateQueries({ queryKey: ['reminders', 'list'] });
}

function cacheActionResult(
  queryClient: QueryClient,
  occurrenceId: string,
  result: OccurrenceActionResult | DoneResult,
): void {
  queryClient.removeQueries({ queryKey: reminderKeys.occurrence(occurrenceId) });
  void queryClient.invalidateQueries({ queryKey: reminderKeys.series(result.series.seriesId) });
  invalidateViews(queryClient);
}

/** A 409 means the cache is stale: refetch the resource so the user sees the current version. */
function refetchOnConflict(
  queryClient: QueryClient,
  error: unknown,
  key: readonly unknown[],
): void {
  const kind = reminderErrorState(error).kind;
  if (kind === 'version_conflict' || kind === 'read_only') {
    void queryClient.invalidateQueries({ queryKey: key });
    invalidateViews(queryClient);
  }
}

// ---------------------------------------------------------------------------
// Calendar and filter
// ---------------------------------------------------------------------------

/** One window of the calendar; the previous window stays on screen while the next one loads. */
export function useCalendar(range: CalendarRange): UseQueryResult<CalendarResponse> {
  return useQuery({
    queryKey: reminderKeys.calendar(range),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ from: range.from, to: range.to });
      if (range.petIds) query.set('petIds', range.petIds.join(','));
      if (range.categories) query.set('categories', range.categories.join(','));
      return apiRequest(`/v1/calendar?${query.toString()}`, {
        schema: CalendarResponseSchema,
        signal,
      });
    },
    placeholderData: keepPreviousData,
  });
}

export function useCalendarFilter(): UseQueryResult<CalendarFilter> {
  return useQuery({
    queryKey: reminderKeys.filter,
    queryFn: ({ signal }) =>
      apiRequest('/v1/calendar/filter', { schema: CalendarFilterSchema, signal }),
  });
}

/** Last write wins (CL-14): no `If-Match`. */
export function usePutCalendarFilter(): UseMutationResult<
  CalendarFilter,
  Error,
  CalendarFilterInput
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body) =>
      apiRequest('/v1/calendar/filter', { method: 'PUT', body, schema: CalendarFilterSchema }),
    onSuccess: (filter) => {
      queryClient.setQueryData(reminderKeys.filter, filter);
    },
  });
}

// ---------------------------------------------------------------------------
// Series
// ---------------------------------------------------------------------------

export function useReminders(
  options: { petId?: string; state?: ReminderListState } = {},
): UseQueryResult<ReminderList> {
  const state = options.state ?? 'active';
  return useQuery({
    queryKey: reminderKeys.list(options.petId, state),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ state });
      if (options.petId) query.set('petId', options.petId);
      return apiRequest(`/v1/reminders?${query.toString()}`, {
        schema: ReminderListSchema,
        signal,
      });
    },
  });
}

export function useReminder(seriesId: string): UseQueryResult<ReminderSeriesDetail> {
  return useQuery({
    queryKey: reminderKeys.series(seriesId),
    queryFn: ({ signal }) =>
      apiRequest(seriesPath(seriesId), { schema: ReminderSeriesDetailSchema, signal }),
  });
}

export function useCreateReminder(): UseMutationResult<
  ReminderSeriesDetail,
  Error,
  { body: ReminderCreateInput; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ body, idempotencyKey }) =>
      apiRequest('/v1/reminders', {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        schema: ReminderSeriesDetailSchema,
      }),
    onSuccess: (detail) => {
      queryClient.setQueryData(reminderKeys.series(detail.series.seriesId), detail);
      invalidateViews(queryClient);
    },
  });
}

/** Cancels the series: history is kept, no further notification (FR-097). */
export function useCancelReminder(
  seriesId: string,
): UseMutationResult<ReminderSeriesDetail, Error, { version: number }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version }) =>
      apiRequest(`${seriesPath(seriesId)}/cancel`, {
        method: 'POST',
        headers: { 'if-match': etagOf(version) },
        schema: ReminderSeriesDetailSchema,
      }),
    onSuccess: (detail) => {
      queryClient.setQueryData(reminderKeys.series(seriesId), detail);
      invalidateViews(queryClient);
    },
    onError: (error) => {
      refetchOnConflict(queryClient, error, reminderKeys.series(seriesId));
    },
  });
}

/** 204 (done) or 202 `{status:'deleting'}` for a very large series: retry until 204. */
export function useDeleteReminder(
  seriesId: string,
): UseMutationResult<ReminderDeleting | undefined, Error, { version: number }> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ version }) =>
      apiRequest<ReminderDeleting | undefined>(seriesPath(seriesId), {
        method: 'DELETE',
        headers: { 'if-match': etagOf(version) },
      }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: reminderKeys.series(seriesId) });
      invalidateViews(queryClient);
    },
    onError: (error) => {
      refetchOnConflict(queryClient, error, reminderKeys.series(seriesId));
    },
  });
}

// ---------------------------------------------------------------------------
// Occurrences
// ---------------------------------------------------------------------------

export function useOccurrence(occurrenceId: string | undefined): UseQueryResult<OccurrenceDetail> {
  return useQuery({
    queryKey: reminderKeys.occurrence(occurrenceId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(occurrencePath(occurrenceId ?? ''), { schema: OccurrenceDetailSchema, signal }),
    enabled: occurrenceId !== undefined,
  });
}

interface OccurrenceVars {
  occurrenceId: string;
  /** Occurrence `version` (0 for a projected occurrence, which the server materialises). */
  version: number;
}

function useOccurrenceAction<
  TVars extends { occurrenceId: string },
  TResult extends OccurrenceActionResult | DoneResult,
>(request: (vars: TVars) => Promise<TResult>): UseMutationResult<TResult, Error, TVars> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: request,
    onSuccess: (result, vars) => {
      cacheActionResult(queryClient, vars.occurrenceId, result);
    },
    onError: (error, vars) => {
      refetchOnConflict(queryClient, error, reminderKeys.occurrence(vars.occurrenceId));
    },
  });
}

/** Edits this occurrence or this and the following ones (CL-09). */
export function useEditOccurrence(): UseMutationResult<
  OccurrenceActionResult,
  Error,
  OccurrenceVars & { edit: OccurrenceEdit }
> {
  return useOccurrenceAction(({ occurrenceId, version, edit }) =>
    apiRequest(occurrencePath(occurrenceId), {
      method: 'PATCH',
      body: edit,
      headers: { 'if-match': etagOf(version) },
      schema: OccurrenceActionResultSchema,
    }),
  );
}

/** "Done" is idempotent by key, not by version (NFR-034): the double tap replays instead of conflicting. */
export function useDoneOccurrence(): UseMutationResult<
  DoneResult,
  Error,
  { occurrenceId: string; input?: DoneInput; idempotencyKey: string }
> {
  return useOccurrenceAction(({ occurrenceId, input, idempotencyKey }) =>
    apiRequest(`${occurrencePath(occurrenceId)}/done`, {
      method: 'POST',
      ...(input ? { body: input } : {}),
      headers: { 'idempotency-key': idempotencyKey },
      schema: DoneResultSchema,
    }),
  );
}

export function useSnoozeOccurrence(): UseMutationResult<
  OccurrenceActionResult,
  Error,
  OccurrenceVars & { snooze: SnoozeInput }
> {
  return useOccurrenceAction(({ occurrenceId, version, snooze }) =>
    apiRequest(`${occurrencePath(occurrenceId)}/snooze`, {
      method: 'POST',
      body: snooze,
      headers: { 'if-match': etagOf(version) },
      schema: OccurrenceActionResultSchema,
    }),
  );
}

export function useUnsnoozeOccurrence(): UseMutationResult<
  OccurrenceActionResult,
  Error,
  OccurrenceVars
> {
  return useOccurrenceAction(({ occurrenceId, version }) =>
    apiRequest(`${occurrencePath(occurrenceId)}/snooze`, {
      method: 'DELETE',
      headers: { 'if-match': etagOf(version) },
      schema: OccurrenceActionResultSchema,
    }),
  );
}

export function useSkipOccurrence(): UseMutationResult<
  DoneResult,
  Error,
  OccurrenceVars & { skip?: SkipInput }
> {
  return useOccurrenceAction(({ occurrenceId, version, skip }) =>
    apiRequest(`${occurrencePath(occurrenceId)}/skip`, {
      method: 'POST',
      ...(skip ? { body: skip } : {}),
      headers: { 'if-match': etagOf(version) },
      schema: DoneResultSchema,
    }),
  );
}

export function useRescheduleOccurrence(): UseMutationResult<
  OccurrenceActionResult,
  Error,
  OccurrenceVars & { reschedule: RescheduleInput }
> {
  return useOccurrenceAction(({ occurrenceId, version, reschedule }) =>
    apiRequest(`${occurrencePath(occurrenceId)}/reschedule`, {
      method: 'POST',
      body: reschedule,
      headers: { 'if-match': etagOf(version) },
      schema: OccurrenceActionResultSchema,
    }),
  );
}
