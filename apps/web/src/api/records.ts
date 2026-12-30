// Health records data layer of 005 [US-018] [US-024..US-030] [FR-062..FR-082] [FR-213]: TanStack Query hooks for every
// record route of the contract. `If-Match` comes from the record `version`, one `Idempotency-Key` per create submission
// (reused on retry), and a 409 surfaces the current server version (`details.current`) to the conflict dialog.
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  DoseListSchema,
  HealthStatusSchema,
  RecordViewSchema,
  TimelinePageSchema,
  type CompleteAppointmentInputSchema,
  type Dose,
  type DoseList,
  type HealthStatus,
  type RecordCategoryValue,
  type RecordCreateSchema,
  type RecordDeletingSchema,
  type RecordPatchSchema,
  type RecordView,
  type StopCourseInputSchema,
  type TimelinePage,
} from '@truffe-pet-health/shared/api/records';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { type z } from 'zod';
import { ApiClientError, apiRequest } from './client.ts';
import { dashboardKeys } from './dashboard.ts';
import { rabiesKeys } from '../rules/api.ts';
import { reminderKeys } from './reminders.ts';

export { newIdempotencyKey, useIdempotencyKey } from './reminders.ts';

export type RecordCreateBody = z.input<typeof RecordCreateSchema>;
export type RecordPatchBody = z.input<typeof RecordPatchSchema>;
export type StopCourseBody = z.input<typeof StopCourseInputSchema>;
export type CompleteAppointmentBody = z.input<typeof CompleteAppointmentInputSchema>;
export type RecordDeleting = z.infer<typeof RecordDeletingSchema>;
export type { Dose, DoseList, HealthStatus, RecordView, TimelinePage };

/** Timeline filters; they live in the URL of the page (FR-080). */
export interface TimelineFilters {
  categories?: readonly RecordCategoryValue[];
  /** Inclusive local dates `YYYY-MM-DD`. */
  from?: string;
  to?: string;
  /** Search text, 1 to 100 characters. Sent to the server only, never stored or logged. */
  q?: string;
  /** Page size (1 to 100, server default 50): the pet profile asks for 5. */
  limit?: number;
}

export const recordKeys = {
  all: ['records'] as const,
  timelineAll: (petId: string) => ['records', petId, 'timeline'] as const,
  timeline: (petId: string, filters: TimelineFilters) =>
    [
      'records',
      petId,
      'timeline',
      filters.categories ? [...filters.categories] : null,
      filters.from ?? null,
      filters.to ?? null,
      filters.q ?? null,
      filters.limit ?? null,
    ] as const,
  detail: (petId: string, recordId: string) => ['records', petId, 'detail', recordId] as const,
  doses: (petId: string, recordId: string, from: string, to: string) =>
    ['records', petId, 'doses', recordId, from, to] as const,
  dosesAll: (petId: string, recordId: string) => ['records', petId, 'doses', recordId] as const,
  health: (petId: string) => ['records', petId, 'health'] as const,
};

const recordsPath = (petId: string): string => `/v1/pets/${encodeURIComponent(petId)}/records`;
const recordPath = (petId: string, recordId: string): string =>
  `${recordsPath(petId)}/${encodeURIComponent(recordId)}`;

// ---------------------------------------------------------------------------
// Error to UI state mapping (by wire code)
// ---------------------------------------------------------------------------

export type RecordErrorState =
  | { kind: 'version_conflict'; current?: unknown }
  | { kind: 'read_only'; reason?: string }
  | { kind: 'validation'; issues: { path: string; code: string }[] }
  | { kind: 'not_found' }
  | { kind: 'rate_limited' }
  | { kind: 'unavailable' }
  | { kind: 'other'; messageKey: string };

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

/** Maps an API failure to the UI state the screens render (conflict dialog, read-only, field issues). */
export function recordErrorState(error: unknown): RecordErrorState {
  if (!(error instanceof ApiClientError)) return { kind: 'other', messageKey: 'unknown' };
  switch (error.code) {
    case 'VERSION_CONFLICT':
      return error.details?.current === undefined
        ? { kind: 'version_conflict' }
        : { kind: 'version_conflict', current: error.details.current };
    case 'RESOURCE_READ_ONLY': {
      const reason = error.details?.reason;
      return typeof reason === 'string' ? { kind: 'read_only', reason } : { kind: 'read_only' };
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

/** A record change can alter the timeline, the pet health status, the dashboard and the calendar. */
function invalidateAfterWrite(queryClient: QueryClient, petId: string): void {
  void queryClient.invalidateQueries({ queryKey: recordKeys.timelineAll(petId) });
  void queryClient.invalidateQueries({ queryKey: recordKeys.health(petId) });
  void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  // The rabies status depends on vaccinations and identification (009, FR-152).
  void queryClient.invalidateQueries({ queryKey: rabiesKeys.all });
  void queryClient.invalidateQueries({ queryKey: reminderKeys.calendarAll });
  void queryClient.invalidateQueries({ queryKey: ['reminders', 'list'] });
}

function cacheRecord(queryClient: QueryClient, record: RecordView): void {
  queryClient.setQueryData(recordKeys.detail(record.petId, record.recordId), record);
  invalidateAfterWrite(queryClient, record.petId);
  void queryClient.invalidateQueries({
    queryKey: recordKeys.dosesAll(record.petId, record.recordId),
  });
}

/** A 409 means the cache is stale: refetch the record so the dialog shows the current version. */
function refetchOnConflict(
  queryClient: QueryClient,
  error: unknown,
  petId: string,
  recordId: string,
): void {
  const kind = recordErrorState(error).kind;
  if (kind === 'version_conflict' || kind === 'read_only') {
    void queryClient.invalidateQueries({ queryKey: recordKeys.detail(petId, recordId) });
    invalidateAfterWrite(queryClient, petId);
  }
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Timeline, newest first, loaded page by page through the signed `nextCursor` (FR-080). */
export function useTimeline(
  petId: string,
  filters: TimelineFilters = {},
): UseInfiniteQueryResult<InfiniteData<TimelinePage, string | undefined>> {
  return useInfiniteQuery({
    queryKey: recordKeys.timeline(petId, filters),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams();
      if (filters.categories && filters.categories.length > 0)
        query.set('categories', filters.categories.join(','));
      if (filters.from) query.set('from', filters.from);
      if (filters.to) query.set('to', filters.to);
      if (filters.q) query.set('q', filters.q);
      if (filters.limit) query.set('limit', String(filters.limit));
      if (pageParam) query.set('cursor', pageParam);
      const qs = query.toString();
      return apiRequest(`${recordsPath(petId)}${qs ? `?${qs}` : ''}`, {
        schema: TimelinePageSchema,
        signal,
      });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useRecord(petId: string, recordId: string | undefined): UseQueryResult<RecordView> {
  return useQuery({
    queryKey: recordKeys.detail(petId, recordId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(recordPath(petId, recordId ?? ''), { schema: RecordViewSchema, signal }),
    enabled: recordId !== undefined,
  });
}

/** Doses of a course in a local date range (at most 92 days, AP-15). */
export function useDoses(
  petId: string,
  recordId: string,
  range: { from: string; to: string },
  enabled = true,
): UseQueryResult<DoseList> {
  return useQuery({
    queryKey: recordKeys.doses(petId, recordId, range.from, range.to),
    queryFn: ({ signal }) => {
      const query = new URLSearchParams({ from: range.from, to: range.to });
      return apiRequest(`${recordPath(petId, recordId)}/doses?${query.toString()}`, {
        schema: DoseListSchema,
        signal,
      });
    },
    enabled,
  });
}

/** Vaccination status per valence, active conditions and courses in progress (FR-066, FR-078). */
export function useHealthStatus(petId: string | undefined): UseQueryResult<HealthStatus> {
  return useQuery({
    queryKey: recordKeys.health(petId ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(`/v1/pets/${encodeURIComponent(petId ?? '')}/health-status`, {
        schema: HealthStatusSchema,
        signal,
      }),
    enabled: petId !== undefined,
  });
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export function useCreateRecord(): UseMutationResult<
  RecordView,
  Error,
  { petId: string; body: RecordCreateBody; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, body, idempotencyKey }) =>
      apiRequest(recordsPath(petId), {
        method: 'POST',
        body,
        headers: { 'idempotency-key': idempotencyKey },
        schema: RecordViewSchema,
      }),
    onSuccess: (record) => {
      cacheRecord(queryClient, record);
    },
  });
}

/** Edit with optimistic locking: the 409 carries `details.current` (see `recordErrorState`). */
export function useUpdateRecord(): UseMutationResult<
  RecordView,
  Error,
  { petId: string; recordId: string; version: number; patch: RecordPatchBody }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, version, patch }) =>
      apiRequest(recordPath(petId, recordId), {
        method: 'PATCH',
        body: patch,
        headers: { 'if-match': etagOf(version) },
        schema: RecordViewSchema,
      }),
    onSuccess: (record) => {
      cacheRecord(queryClient, record);
    },
    onError: (error, vars) => {
      refetchOnConflict(queryClient, error, vars.petId, vars.recordId);
    },
  });
}

/** 204 (done) or 202 `{status:'deleting'}` for a large course: retry the same request until 204. */
export function useDeleteRecord(): UseMutationResult<
  RecordDeleting | undefined,
  Error,
  { petId: string; recordId: string; version: number; reminders?: 'cancel' | 'keep' }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, version, reminders }) =>
      apiRequest<RecordDeleting | undefined>(
        `${recordPath(petId, recordId)}${reminders ? `?reminders=${reminders}` : ''}`,
        { method: 'DELETE', headers: { 'if-match': etagOf(version) } },
      ),
    onSuccess: (_result, vars) => {
      queryClient.removeQueries({ queryKey: recordKeys.detail(vars.petId, vars.recordId) });
      invalidateAfterWrite(queryClient, vars.petId);
    },
    onError: (error, vars) => {
      refetchOnConflict(queryClient, error, vars.petId, vars.recordId);
    },
  });
}

export function useStopCourse(): UseMutationResult<
  RecordView,
  Error,
  { petId: string; recordId: string; version: number; input: StopCourseBody }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, version, input }) =>
      apiRequest(`${recordPath(petId, recordId)}/stop`, {
        method: 'POST',
        body: input,
        headers: { 'if-match': etagOf(version) },
        schema: RecordViewSchema,
      }),
    onSuccess: (record) => {
      cacheRecord(queryClient, record);
    },
    onError: (error, vars) => {
      refetchOnConflict(queryClient, error, vars.petId, vars.recordId);
    },
  });
}

export function useCompleteAppointment(): UseMutationResult<
  RecordView,
  Error,
  { petId: string; recordId: string; version: number; input: CompleteAppointmentBody }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, version, input }) =>
      apiRequest(`${recordPath(petId, recordId)}/complete`, {
        method: 'POST',
        body: input,
        headers: { 'if-match': etagOf(version) },
        schema: RecordViewSchema,
      }),
    onSuccess: (record) => {
      cacheRecord(queryClient, record);
    },
    onError: (error, vars) => {
      refetchOnConflict(queryClient, error, vars.petId, vars.recordId);
    },
  });
}

export function useCancelAppointment(): UseMutationResult<
  RecordView,
  Error,
  { petId: string; recordId: string; version: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ petId, recordId, version }) =>
      apiRequest(`${recordPath(petId, recordId)}/cancel`, {
        method: 'POST',
        headers: { 'if-match': etagOf(version) },
        schema: RecordViewSchema,
      }),
    onSuccess: (record) => {
      cacheRecord(queryClient, record);
    },
    onError: (error, vars) => {
      refetchOnConflict(queryClient, error, vars.petId, vars.recordId);
    },
  });
}
