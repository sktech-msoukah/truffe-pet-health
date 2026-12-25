import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import { ApiClientError } from './client.ts';
import type * as ClientModule from './client.ts';
import { dashboardKeys } from './dashboard.ts';
import {
  recordErrorState,
  recordKeys,
  useCancelAppointment,
  useCreateRecord,
  useDeleteRecord,
  useHealthStatus,
  useStopCourse,
  useTimeline,
  useUpdateRecord,
} from './records.ts';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const REC = '01JAAAAAAAAAAAAAAAAAAAAAAA';

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    wrap: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  };
}
const err = (code: ApiClientError['code'], status: number, details?: Record<string, unknown>) =>
  new ApiClientError({ status, code, messageKey: 'x', ...(details ? { details } : {}) });
type Call = [string, { method?: string; headers?: Record<string, string>; body?: unknown }];
const lastCall = (): Call => api.apiRequest.mock.calls.at(-1)! as Call;

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('records data layer', () => {
  it('[FR-080] [US-030] the timeline sends the filters and follows the signed cursor', async () => {
    api.apiRequest
      .mockResolvedValueOnce({ items: [], nextCursor: 'abc' })
      .mockResolvedValueOnce({ items: [] });
    const { wrap } = wrapper();
    const { result } = renderHook(
      () =>
        useTimeline(PET, {
          categories: ['vaccination', 'visit'],
          from: '2027-01-01',
          to: '2027-02-01',
          q: 'rage',
        }),
      { wrapper: wrap },
    );
    await waitFor(() => {
      expect(result.current.hasNextPage).toBe(true);
    });
    const first = new URL(`http://x${api.apiRequest.mock.calls[0]![0] as string}`);
    expect(first.pathname).toBe(`/v1/pets/${PET}/records`);
    expect(first.searchParams.get('categories')).toBe('vaccination,visit');
    expect(first.searchParams.get('from')).toBe('2027-01-01');
    expect(first.searchParams.get('to')).toBe('2027-02-01');
    expect(first.searchParams.get('q')).toBe('rage');
    expect(first.searchParams.has('cursor')).toBe(false);
    await result.current.fetchNextPage();
    const second = new URL(`http://x${api.apiRequest.mock.calls[1]![0] as string}`);
    expect(second.searchParams.get('cursor')).toBe('abc');
  });

  it('[FR-062] [NFR-034] create sends one Idempotency-Key and refreshes timeline, dashboard and calendar', async () => {
    const record = { recordId: REC, petId: PET, version: 1 };
    api.apiRequest.mockResolvedValue(record);
    const { client, wrap } = wrapper();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useCreateRecord(), { wrapper: wrap });
    await result.current.mutateAsync({
      petId: PET,
      body: { category: 'visit' } as never,
      idempotencyKey: 'k-0123456789abcdef',
    });
    const [path, options] = lastCall();
    expect(path).toBe(`/v1/pets/${PET}/records`);
    expect(options.method).toBe('POST');
    expect(options.headers?.['idempotency-key']).toBe('k-0123456789abcdef');
    expect(client.getQueryData(recordKeys.detail(PET, REC))).toEqual(record);
    const keys = invalidate.mock.calls.map((c) => c[0]?.queryKey);
    expect(keys).toContainEqual(recordKeys.timelineAll(PET));
    expect(keys).toContainEqual(dashboardKeys.all);
    expect(keys).toContainEqual(['calendar']);
  });

  it('[FR-082] [FR-213] update, stop and cancel send If-Match from the record version', async () => {
    api.apiRequest.mockResolvedValue({ recordId: REC, petId: PET, version: 5 });
    const { wrap } = wrapper();
    const update = renderHook(() => useUpdateRecord(), { wrapper: wrap });
    await update.result.current.mutateAsync({
      petId: PET,
      recordId: REC,
      version: 4,
      patch: { category: 'visit' } as never,
    });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/records/${REC}`);
    expect(lastCall()[1].method).toBe('PATCH');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v4"');
    const stop = renderHook(() => useStopCourse(), { wrapper: wrap });
    await stop.result.current.mutateAsync({
      petId: PET,
      recordId: REC,
      version: 5,
      input: {} as never,
    });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/records/${REC}/stop`);
    expect(lastCall()[1].headers?.['if-match']).toBe('"v5"');
    const cancel = renderHook(() => useCancelAppointment(), { wrapper: wrap });
    await cancel.result.current.mutateAsync({ petId: PET, recordId: REC, version: 6 });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/records/${REC}/cancel`);
    expect(lastCall()[1].headers?.['if-match']).toBe('"v6"');
  });

  it('[FR-082] delete carries the reminders choice and removes the cached record', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    const { client, wrap } = wrapper();
    client.setQueryData(recordKeys.detail(PET, REC), { recordId: REC });
    const { result } = renderHook(() => useDeleteRecord(), { wrapper: wrap });
    await result.current.mutateAsync({
      petId: PET,
      recordId: REC,
      version: 2,
      reminders: 'cancel',
    });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/records/${REC}?reminders=cancel`);
    expect(lastCall()[1].method).toBe('DELETE');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v2"');
    expect(client.getQueryData(recordKeys.detail(PET, REC))).toBeUndefined();
  });

  it('[FR-213] a 409 surfaces details.current and refetches the record', async () => {
    const current = { recordId: REC, version: 7 };
    const conflict = err('VERSION_CONFLICT', 409, { current });
    api.apiRequest.mockRejectedValue(conflict);
    const { client, wrap } = wrapper();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useUpdateRecord(), { wrapper: wrap });
    await expect(
      result.current.mutateAsync({ petId: PET, recordId: REC, version: 4, patch: {} as never }),
    ).rejects.toBe(conflict);
    expect(recordErrorState(conflict)).toEqual({ kind: 'version_conflict', current });
    expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toContainEqual(
      recordKeys.detail(PET, REC),
    );
  });

  it('[FR-066] the health status is read from the pet route, disabled without a pet', async () => {
    api.apiRequest.mockResolvedValue({});
    const { wrap } = wrapper();
    renderHook(() => useHealthStatus(undefined), { wrapper: wrap });
    expect(api.apiRequest).not.toHaveBeenCalled();
    renderHook(() => useHealthStatus(PET), { wrapper: wrap });
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalled();
    });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/health-status`);
  });

  it('[US-025] error states map by wire code', () => {
    expect(recordErrorState(err('RESOURCE_READ_ONLY', 409, { reason: 'not_a_course' }))).toEqual({
      kind: 'read_only',
      reason: 'not_a_course',
    });
    expect(
      recordErrorState(
        err('VALIDATION_FAILED', 400, { issues: [{ path: ['date'], code: 'date_in_future' }] }),
      ),
    ).toEqual({ kind: 'validation', issues: [{ path: 'date', code: 'date_in_future' }] });
    expect(recordErrorState(err('RATE_LIMITED', 429))).toEqual({ kind: 'rate_limited' });
    expect(recordErrorState(err('UNKNOWN', 404))).toEqual({ kind: 'not_found' });
    expect(recordErrorState(err('UNKNOWN', 503))).toEqual({ kind: 'unavailable' });
    expect(recordErrorState(new Error('boom'))).toEqual({ kind: 'other', messageKey: 'unknown' });
  });
});
