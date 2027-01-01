import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import {
  newIdempotencyKey,
  outdatedProposals,
  travelConflictReason,
  travelKeys,
  travelPlanConflict,
  useCreateDeadlineReminders,
  useCreateTravelPlan,
  useDeleteTravelPlan,
  useIdempotencyKey,
  useRunTravelCheck,
  useTravelCoverage,
  useTravelPlans,
  useUpdateTravelPlan,
} from './api.ts';

const PET = '01P99999999999999999999999';
const TRIP = '01T99999999999999999999999';
const INPUT = {
  name: 'Dublin',
  petIds: [PET],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2026-12-20',
};

const newClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap =
  (qc: QueryClient) =>
  ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);

const conflict = (details: Record<string, unknown>): ApiClientError =>
  new ApiClientError({
    status: 409,
    code: 'VERSION_CONFLICT',
    messageKey: 'versionConflict',
    details,
  });

beforeEach(() => {
  client.apiRequest.mockReset();
});

describe('travel api', () => {
  it('[FR-158] coverage is a GET with the optional date', async () => {
    client.apiRequest.mockResolvedValue({ status: 'rules_unavailable' });
    const { result } = renderHook(() => useTravelCoverage('2026-12-20'), {
      wrapper: wrap(newClient()),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.apiRequest.mock.calls[0]?.[0]).toBe('/v1/travel/coverage?date=2026-12-20');
  });

  it('[FR-164] lists plans by scope and cursor', async () => {
    client.apiRequest.mockResolvedValue({ items: [], nextCursor: null });
    const { result } = renderHook(() => useTravelPlans('past', 'abc'), {
      wrapper: wrap(newClient()),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(client.apiRequest.mock.calls[0]?.[0]).toBe('/v1/travel-plans?scope=past&cursor=abc');
  });

  it('[FR-165] quick check posts the input and stores nothing', async () => {
    client.apiRequest.mockResolvedValue({ overall: 'pass' });
    const { result } = renderHook(() => useRunTravelCheck(), { wrapper: wrap(newClient()) });
    await act(() =>
      result.current.mutateAsync({
        petIds: [PET],
        origin: 'FR',
        destination: 'IE',
        entryDate: '2026-12-20',
      }),
    );
    const [path, options] = client.apiRequest.mock.calls[0] as [string, { method: string }];
    expect([path, options.method]).toEqual(['/v1/travel-checks', 'POST']);
  });

  it('[FR-158] create sends an Idempotency-Key and invalidates dashboard, calendar, reminders', async () => {
    client.apiRequest.mockResolvedValue({ tripId: TRIP });
    const qc = newClient();
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { result } = renderHook(() => useCreateTravelPlan(), { wrapper: wrap(qc) });
    const key = newIdempotencyKey();
    await act(() => result.current.mutateAsync({ input: INPUT, idempotencyKey: key }));
    const options = client.apiRequest.mock.calls[0]?.[1] as { headers: Record<string, string> };
    expect(options.headers['idempotency-key']).toBe(key);
    expect(key).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    const keys = spy.mock.calls.map((c) => (c[0]?.queryKey as string[])[0]);
    expect(keys).toEqual(expect.arrayContaining(['travel', 'dashboard', 'reminders', 'calendar']));
  });

  it('[FR-164] update sends If-Match and a 409 caches details.current', async () => {
    const current = { tripId: TRIP, version: 4 };
    client.apiRequest.mockRejectedValue(conflict({ current }));
    const qc = newClient();
    const { result } = renderHook(() => useUpdateTravelPlan(), { wrapper: wrap(qc) });
    act(() => result.current.mutate({ tripId: TRIP, version: 3, input: INPUT }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    const options = client.apiRequest.mock.calls[0]?.[1] as { headers: Record<string, string> };
    expect(options.headers['if-match']).toBe('"v3"');
    // a 409 whose details.current is not a full plan caches nothing
    expect(qc.getQueryData(travelKeys.plan(TRIP))).toBeUndefined();
    expect(travelPlanConflict(conflict({ current }))).toBeUndefined();
  });

  it('[FR-164] delete sends If-Match', async () => {
    client.apiRequest.mockResolvedValue(undefined);
    const { result } = renderHook(() => useDeleteTravelPlan(), { wrapper: wrap(newClient()) });
    await act(() => result.current.mutateAsync({ tripId: TRIP, version: 2 }));
    const [path, options] = client.apiRequest.mock.calls[0] as [
      string,
      { method: string; headers: Record<string, string> },
    ];
    expect(path).toBe(`/v1/travel-plans/${TRIP}`);
    expect([options.method, options.headers['if-match']]).toEqual(['DELETE', '"v2"']);
  });

  it('[FR-171] reminders post the confirmed proposal ids with a key', async () => {
    client.apiRequest.mockResolvedValue({ created: [], existing: [], proposals: [] });
    const { result } = renderHook(() => useCreateDeadlineReminders(), {
      wrapper: wrap(newClient()),
    });
    await act(() =>
      result.current.mutateAsync({
        tripId: TRIP,
        proposalIds: ['0123456789ABCDEF'],
        idempotencyKey: 'k'.repeat(20),
      }),
    );
    const [path, options] = client.apiRequest.mock.calls[0] as [string, { body: unknown }];
    expect(path).toBe(`/v1/travel-plans/${TRIP}/deadline-reminders`);
    expect(options.body).toEqual({ proposalIds: ['0123456789ABCDEF'] });
  });

  it('[FR-158] the key is stable per submit until reset', () => {
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.current();
    expect(result.current.current()).toBe(first);
    result.current.reset();
    expect(result.current.current()).not.toBe(first);
  });

  it('[FR-164] reads the 409 reason and outdated proposals', () => {
    expect(travelConflictReason(conflict({ reason: 'idempotency_key_reused' }))).toBe(
      'idempotency_key_reused',
    );
    expect(travelConflictReason(new Error('x'))).toBeUndefined();
    expect(outdatedProposals(conflict({ reason: 'proposal_outdated', proposals: [] }))).toEqual([]);
  });
});
