import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import { ApiClientError } from './client.ts';
import type * as ClientModule from './client.ts';
import {
  newIdempotencyKey,
  reminderErrorState,
  reminderKeys,
  useCalendar,
  useCancelReminder,
  useCreateReminder,
  useDoneOccurrence,
  useIdempotencyKey,
  usePutCalendarFilter,
  useRescheduleOccurrence,
  useSnoozeOccurrence,
} from './reminders.ts';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const SERIES = '01JAAAAAAAAAAAAAAAAAAAAAAA';
const OCC = `${PET}.${SERIES}.000001`;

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

beforeEach(() => {
  api.apiRequest.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('reminders data layer', () => {
  it('[US-032] [FR-087] Idempotency-Key matches the contract and is reused until renewed', () => {
    expect(newIdempotencyKey()).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.current();
    expect(result.current.current()).toBe(first);
    result.current.renew();
    expect(result.current.current()).not.toBe(first);
  });

  it('[US-031] [FR-083] the calendar window is requested with comma-separated filters', async () => {
    api.apiRequest.mockResolvedValue({});
    const { wrap } = wrapper();
    renderHook(
      () =>
        useCalendar({
          from: '2027-03-01',
          to: '2027-03-31',
          petIds: [PET],
          categories: ['vaccination', 'travel'],
        }),
      { wrapper: wrap },
    );
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalled();
    });
    const url = new URL(`http://x${api.apiRequest.mock.calls[0]![0] as string}`);
    expect(url.pathname).toBe('/v1/calendar');
    expect(url.searchParams.get('from')).toBe('2027-03-01');
    expect(url.searchParams.get('petIds')).toBe(PET);
    expect(url.searchParams.get('categories')).toBe('vaccination,travel');
  });

  it('[US-032] [FR-090] create sends the Idempotency-Key and seeds the series cache', async () => {
    const detail = { series: { seriesId: SERIES }, current: null, history: [] };
    api.apiRequest.mockResolvedValue(detail);
    const { client, wrap } = wrapper();
    const { result } = renderHook(() => useCreateReminder(), { wrapper: wrap });
    await result.current.mutateAsync({
      body: { petId: PET, title: 'Rabies' } as never,
      idempotencyKey: 'k-0123456789abcdef',
    });
    const [path, options] = api.apiRequest.mock.calls[0]! as [
      string,
      { method: string; headers: Record<string, string> },
    ];
    expect(path).toBe('/v1/reminders');
    expect(options.method).toBe('POST');
    expect(options.headers['idempotency-key']).toBe('k-0123456789abcdef');
    expect(client.getQueryData(reminderKeys.series(SERIES))).toEqual(detail);
  });

  it('[US-035] [FR-097] cancel and snooze send If-Match from the resource version', async () => {
    api.apiRequest.mockResolvedValue({ occurrence: {}, series: { seriesId: SERIES } });
    const { wrap } = wrapper();
    const cancel = renderHook(() => useCancelReminder(SERIES), { wrapper: wrap });
    await cancel.result.current.mutateAsync({ version: 4 });
    expect(api.apiRequest.mock.calls[0]![0]).toBe(`/v1/reminders/${SERIES}/cancel`);
    expect(
      (api.apiRequest.mock.calls[0]![1] as { headers?: Record<string, string> }).headers?.[
        'if-match'
      ],
    ).toBe('"v4"');

    const snooze = renderHook(() => useSnoozeOccurrence(), { wrapper: wrap });
    await snooze.result.current.mutateAsync({
      occurrenceId: OCC,
      version: 0,
      snooze: { preset: '1d' },
    });
    expect(api.apiRequest.mock.calls[1]![0]).toBe(`/v1/occurrences/${OCC}/snooze`);
    expect(
      (api.apiRequest.mock.calls[1]![1] as { headers?: Record<string, string> }).headers?.[
        'if-match'
      ],
    ).toBe('"v0"');
  });

  it('[US-034] [FR-093] done is keyed by Idempotency-Key and invalidates the calendar', async () => {
    api.apiRequest.mockResolvedValue({ occurrence: {}, series: { seriesId: SERIES }, next: null });
    const { client, wrap } = wrapper();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useDoneOccurrence(), { wrapper: wrap });
    await result.current.mutateAsync({ occurrenceId: OCC, idempotencyKey: 'done-0123456789abc' });
    const options = api.apiRequest.mock.calls[0]![1] as { headers: Record<string, string> };
    expect(options.headers['idempotency-key']).toBe('done-0123456789abc');
    expect(options.headers?.['if-match']).toBeUndefined();
    expect(spy).toHaveBeenCalledWith({ queryKey: reminderKeys.calendarAll });
  });

  it('[US-035] [FR-095] a 409 version conflict refetches the occurrence and the calendar', async () => {
    api.apiRequest.mockRejectedValue(err('VERSION_CONFLICT', 409, { current: { version: 7 } }));
    const { client, wrap } = wrapper();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useRescheduleOccurrence(), { wrapper: wrap });
    await expect(
      result.current.mutateAsync({
        occurrenceId: OCC,
        version: 1,
        reschedule: { dueDate: '2027-04-01' },
      }),
    ).rejects.toBeInstanceOf(ApiClientError);
    expect(spy).toHaveBeenCalledWith({ queryKey: reminderKeys.occurrence(OCC) });
    expect(spy).toHaveBeenCalledWith({ queryKey: reminderKeys.calendarAll });
  });

  it('[US-031] [FR-084] the filter write replaces the cached filter (last write wins, no If-Match)', async () => {
    const filter = { petIds: [PET], categories: [], updatedAt: null };
    api.apiRequest.mockResolvedValue(filter);
    const { client, wrap } = wrapper();
    const { result } = renderHook(() => usePutCalendarFilter(), { wrapper: wrap });
    await result.current.mutateAsync({ petIds: [PET], categories: [] });
    expect(
      (api.apiRequest.mock.calls[0]![1] as { headers?: Record<string, string> }).headers,
    ).toBeUndefined();
    expect(client.getQueryData(reminderKeys.filter)).toEqual(filter);
  });

  it('[US-035] [FR-095] maps wire codes to UI states', () => {
    expect(reminderErrorState(err('VERSION_CONFLICT', 409, { current: { version: 4 } }))).toEqual({
      kind: 'version_conflict',
      current: { version: 4 },
    });
    expect(reminderErrorState(err('VERSION_CONFLICT', 409))).toEqual({ kind: 'version_conflict' });
    expect(
      reminderErrorState(err('RESOURCE_READ_ONLY', 409, { reason: 'occurrence_closed' })),
    ).toEqual({
      kind: 'read_only',
      reason: 'occurrence_closed',
    });
    expect(reminderErrorState(err('RESOURCE_READ_ONLY', 409, { reason: 'weird' }))).toEqual({
      kind: 'read_only',
    });
    expect(
      reminderErrorState(
        err('VALIDATION_FAILED', 400, {
          issues: [{ path: ['leadDays'], code: 'lead_exceeds_interval' }],
        }),
      ),
    ).toEqual({
      kind: 'validation',
      issues: [{ path: 'leadDays', code: 'lead_exceeds_interval' }],
    });
    expect(reminderErrorState(err('RATE_LIMITED', 429))).toEqual({ kind: 'rate_limited' });
    expect(reminderErrorState(err('NOT_FOUND', 404))).toEqual({ kind: 'not_found' });
    expect(reminderErrorState(new Error('boom'))).toEqual({ kind: 'other', messageKey: 'unknown' });
  });
});
