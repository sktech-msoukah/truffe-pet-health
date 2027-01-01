// Travel readiness data layer of 010 [FR-046] [FR-158] [FR-164] [FR-171] [FR-172]: the 9 operations of
// contracts/openapi.yaml as TanStack Query hooks. Writes carry `If-Match` (the plan `version`) or an
// `Idempotency-Key` (one per form submit, see `useIdempotencyKey`); a 409 `VERSION_CONFLICT` holds the current plan
// in `details.current`. Writes invalidate the dashboard, the calendar, the reminders and the notification bell.
import { etagOf } from '@truffe-pet-health/shared/api/pets';
import {
  DeadlineRemindersRequestSchema,
  DeadlineRemindersResponseSchema,
  TravelCheckResultSchema,
  TravelCoverageSchema,
  TravelPlanListSchema,
  TravelPlanViewSchema,
  TravelResultsListSchema,
  type DeadlineRemindersRequest,
  type StoredCheckResult,
  type TravelCheckInput,
  type TravelCheckResult,
  type TravelCoverage,
  type TravelPlanInput,
  type TravelPlanList,
  type TravelPlanView,
} from '@truffe-pet-health/shared/api/travel';
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import { ApiClientError, apiRequest } from '../api/client.ts';
import { dashboardKeys } from '../api/dashboard.ts';
import { notificationKeys } from '../api/notifications.ts';
import { reminderKeys } from '../api/reminders.ts';

export type {
  StoredCheckResult,
  TravelCheckInput,
  TravelCheckResult,
  TravelCoverage,
  TravelPlanInput,
  TravelPlanList,
  TravelPlanView,
};
export type DeadlineRemindersResponse = ReturnType<typeof DeadlineRemindersResponseSchema.parse>;
export type TravelScope = 'upcoming' | 'past';

export const travelKeys = {
  all: ['travel'] as const,
  coverage: (date?: string) => ['travel', 'coverage', date ?? null] as const,
  list: (scope: TravelScope) => ['travel', 'plans', scope] as const,
  plan: (tripId: string, lang?: string) => ['travel', 'plan', tripId, lang ?? null] as const,
  planAll: (tripId: string) => ['travel', 'plan', tripId] as const,
  results: (tripId: string) => ['travel', 'results', tripId] as const,
};

const planPath = (tripId: string): string => `/v1/travel-plans/${encodeURIComponent(tripId)}`;

// ---------------------------------------------------------------------------
// Idempotency key (one per form submit)
// ---------------------------------------------------------------------------

/** A fresh key: 32 characters from `crypto.randomUUID()` (contract: 16 to 64 of `[A-Za-z0-9_-]`). */
export function newIdempotencyKey(): string {
  return globalThis.crypto.randomUUID().replaceAll('-', '');
}

/**
 * The key of the current submit. `current()` returns the same key until `reset()`, so a retry after a network error
 * or a 5xx replays the same request; call `reset()` after a success or when the form content changes.
 */
export function useIdempotencyKey(): { current: () => string; reset: () => void } {
  const ref = useRef<string | null>(null);
  const current = useCallback((): string => {
    ref.current ??= newIdempotencyKey();
    return ref.current;
  }, []);
  const reset = useCallback((): void => {
    ref.current = null;
  }, []);
  return { current, reset };
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The current plan carried by a 409 `VERSION_CONFLICT` (`details.current`), else `undefined`. */
export function travelPlanConflict(error: unknown): TravelPlanView | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 409) return undefined;
  const parsed = TravelPlanViewSchema.safeParse(error.details?.current);
  return parsed.success ? parsed.data : undefined;
}

/** `details.reason` of a 409 (`idempotency_key_reused`, `trip_past`, `proposal_outdated`), else `undefined`. */
export function travelConflictReason(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError) || error.status !== 409) return undefined;
  const reason = error.details?.reason;
  return typeof reason === 'string' ? reason : undefined;
}

/** The refreshed proposals carried by `RESOURCE_READ_ONLY` / `proposal_outdated` (`details.proposals`). */
export function outdatedProposals(error: unknown): DeadlineRemindersResponse['proposals'] {
  if (travelConflictReason(error) !== 'proposal_outdated') return [];
  const parsed = DeadlineRemindersResponseSchema.shape.proposals.safeParse(
    (error as ApiClientError).details?.proposals,
  );
  return parsed.success ? parsed.data : [];
}

// ---------------------------------------------------------------------------
// Plain functions
// ---------------------------------------------------------------------------

export function fetchTravelCoverage(date?: string, signal?: AbortSignal): Promise<TravelCoverage> {
  const search = date ? `?${new URLSearchParams({ date }).toString()}` : '';
  return apiRequest(`/v1/travel/coverage${search}`, {
    schema: TravelCoverageSchema,
    ...(signal ? { signal } : {}),
  });
}

export function runTravelCheck(input: TravelCheckInput): Promise<TravelCheckResult> {
  return apiRequest('/v1/travel-checks', {
    method: 'POST',
    body: input,
    schema: TravelCheckResultSchema,
  });
}

export function fetchTravelPlans(
  scope: TravelScope,
  cursor?: string,
  signal?: AbortSignal,
): Promise<TravelPlanList> {
  const query = new URLSearchParams({ scope, ...(cursor ? { cursor } : {}) });
  return apiRequest(`/v1/travel-plans?${query.toString()}`, {
    schema: TravelPlanListSchema,
    ...(signal ? { signal } : {}),
  });
}

export function fetchTravelPlan(
  tripId: string,
  lang?: 'fr' | 'en',
  signal?: AbortSignal,
): Promise<TravelPlanView> {
  const search = lang ? `?${new URLSearchParams({ lang }).toString()}` : '';
  return apiRequest(`${planPath(tripId)}${search}`, {
    schema: TravelPlanViewSchema,
    ...(signal ? { signal } : {}),
  });
}

export function createTravelPlan(
  input: TravelPlanInput,
  idempotencyKey: string,
): Promise<TravelPlanView> {
  return apiRequest('/v1/travel-plans', {
    method: 'POST',
    body: input,
    schema: TravelPlanViewSchema,
    headers: { 'idempotency-key': idempotencyKey },
  });
}

export function updateTravelPlan(
  tripId: string,
  version: number,
  input: TravelPlanInput,
): Promise<TravelPlanView> {
  return apiRequest(planPath(tripId), {
    method: 'PUT',
    body: input,
    schema: TravelPlanViewSchema,
    headers: { 'if-match': etagOf(version) },
  });
}

export function deleteTravelPlan(tripId: string, version: number): Promise<void> {
  return apiRequest<void>(planPath(tripId), {
    method: 'DELETE',
    headers: { 'if-match': etagOf(version) },
  });
}

export function fetchTravelResults(
  tripId: string,
  before?: string,
  signal?: AbortSignal,
): Promise<{ items: StoredCheckResult[] }> {
  const search = before ? `?${new URLSearchParams({ before }).toString()}` : '';
  return apiRequest(`${planPath(tripId)}/results${search}`, {
    schema: TravelResultsListSchema,
    ...(signal ? { signal } : {}),
  });
}

export function createDeadlineReminders(
  tripId: string,
  request: DeadlineRemindersRequest,
  idempotencyKey: string,
): Promise<DeadlineRemindersResponse> {
  return apiRequest(`${planPath(tripId)}/deadline-reminders`, {
    method: 'POST',
    body: DeadlineRemindersRequestSchema.parse(request),
    schema: DeadlineRemindersResponseSchema,
    headers: { 'idempotency-key': idempotencyKey },
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Covered origins and destinations (rules version of `date`, default today). */
export function useTravelCoverage(date?: string, enabled = true): UseQueryResult<TravelCoverage> {
  return useQuery({
    queryKey: travelKeys.coverage(date),
    queryFn: ({ signal }) => fetchTravelCoverage(date, signal),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Trips of a scope, first page. Further pages: `fetchTravelPlans(scope, nextCursor)`. */
export function useTravelPlans(
  scope: TravelScope,
  cursor?: string,
  enabled = true,
): UseQueryResult<TravelPlanList> {
  return useQuery({
    queryKey: [...travelKeys.list(scope), cursor ?? null] as const,
    queryFn: ({ signal }) => fetchTravelPlans(scope, cursor, signal),
    enabled,
  });
}

/** A plan, re-evaluated by the server on open (upcoming), so never reused from a stale cache. */
export function useTravelPlan(
  tripId: string | undefined,
  lang?: 'fr' | 'en',
  enabled = true,
): UseQueryResult<TravelPlanView> {
  return useQuery({
    queryKey: travelKeys.plan(tripId ?? '', lang),
    queryFn: ({ signal }) => fetchTravelPlan(tripId ?? '', lang, signal),
    enabled: enabled && tripId !== undefined,
    staleTime: 0,
  });
}

export function useTravelResults(
  tripId: string | undefined,
  before?: string,
  enabled = true,
): UseQueryResult<{ items: StoredCheckResult[] }> {
  return useQuery({
    queryKey: [...travelKeys.results(tripId ?? ''), before ?? null] as const,
    queryFn: ({ signal }) => fetchTravelResults(tripId ?? '', before, signal),
    enabled: enabled && tripId !== undefined,
  });
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** After a write: trips, dashboard card, calendar trip layer, reminders and the bell. */
export function invalidateTravelWrites(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: travelKeys.all }),
    queryClient.invalidateQueries({ queryKey: dashboardKeys.all }),
    queryClient.invalidateQueries({ queryKey: reminderKeys.all }),
    queryClient.invalidateQueries({ queryKey: reminderKeys.calendarAll }),
    queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
  ]);
}

/** Quick check, nothing stored (a mutation: it is a POST and never cached). */
export function useRunTravelCheck(): UseMutationResult<TravelCheckResult, Error, TravelCheckInput> {
  return useMutation({ mutationFn: runTravelCheck });
}

export function useCreateTravelPlan(): UseMutationResult<
  TravelPlanView,
  Error,
  { input: TravelPlanInput; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }) => createTravelPlan(input, idempotencyKey),
    onSuccess: (view) => {
      queryClient.setQueryData(travelKeys.plan(view.tripId), view);
      return invalidateTravelWrites(queryClient);
    },
  });
}

/** On a 409 `VERSION_CONFLICT` the current plan of `details.current` replaces the cached one. */
export function useUpdateTravelPlan(): UseMutationResult<
  TravelPlanView,
  Error,
  { tripId: string; version: number; input: TravelPlanInput }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, version, input }) => updateTravelPlan(tripId, version, input),
    onSuccess: () => invalidateTravelWrites(queryClient),
    onError: (error, { tripId }) => {
      const current = travelPlanConflict(error);
      if (current) queryClient.setQueryData(travelKeys.plan(tripId), current);
    },
  });
}

export function useDeleteTravelPlan(): UseMutationResult<
  void,
  Error,
  { tripId: string; version: number }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, version }) => deleteTravelPlan(tripId, version),
    onSuccess: (_data, { tripId }) => {
      queryClient.removeQueries({ queryKey: travelKeys.planAll(tripId) });
      queryClient.removeQueries({ queryKey: travelKeys.results(tripId) });
      return invalidateTravelWrites(queryClient);
    },
    onError: (error, { tripId }) => {
      const current = travelPlanConflict(error);
      if (current) queryClient.setQueryData(travelKeys.plan(tripId), current);
    },
  });
}

/** Only called after the user confirms the proposals (CL-21). */
export function useCreateDeadlineReminders(): UseMutationResult<
  DeadlineRemindersResponse,
  Error,
  { tripId: string; proposalIds: string[]; idempotencyKey: string }
> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, proposalIds, idempotencyKey }) =>
      createDeadlineReminders(tripId, { proposalIds }, idempotencyKey),
    onSuccess: (_data, { tripId }) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: travelKeys.planAll(tripId) }),
        invalidateTravelWrites(queryClient),
      ]),
  });
}
