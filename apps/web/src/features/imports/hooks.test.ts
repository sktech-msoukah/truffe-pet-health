import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { dashboardKeys } from '../../api/dashboard.ts';
import { IMPORT_POLL_STOP_MS, PAGE_URL_STALE_TIME_MS, importKeys } from './api.ts';
import {
  refreshImportPageUrls,
  useConfirmImport,
  useDecideReminderProposal,
  useDiscardImport,
  useFilePageUrls,
  useImportPolling,
  useImports,
  useProposalAutosave,
  useSubmitImport,
} from './hooks.ts';

const IMP = '01JIIIIIIIIIIIIIIIIIIIIIII';
const PROP = '01JPPPPPPPPPPPPPPPPPPPPPPP';
type Call = [string, { method?: string; headers?: Record<string, string>; body?: unknown }];
const callsTo = (fragment: string): Call[] =>
  client.apiRequest.mock.calls.filter((c) => String((c as Call)[0]).includes(fragment)) as Call[];

function wrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    queryClient,
    wrap: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children),
  };
}
const view = (status: string, extra: Record<string, unknown> = {}) => ({
  importId: IMP,
  status,
  version: 1,
  ...extra,
});
const proposal = (version: number) => ({ proposalId: PROP, version });

beforeEach(() => {
  client.apiRequest.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('imports hooks, polling', () => {
  it('[FR-126] [CL-04] polls every 3 s and stops once the import is settled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client.apiRequest
      .mockResolvedValueOnce(view('processing'))
      .mockResolvedValueOnce(view('processing'))
      .mockResolvedValue(view('ready_for_review'));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useImportPolling(IMP), { wrapper: wrap });
    await waitFor(() => expect(result.current.query.data?.status).toBe('processing'));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(result.current.query.data?.status).toBe('ready_for_review'));
    const calls = client.apiRequest.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(client.apiRequest.mock.calls.length).toBe(calls);
    expect(result.current.timedOut).toBe(false);
  });

  it('[FR-126] [CL-04] after 10 minutes of processing the polling stops and "You can leave" shows', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client.apiRequest.mockResolvedValue(view('processing'));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useImportPolling(IMP), { wrapper: wrap });
    await waitFor(() => expect(result.current.query.data).toBeDefined());
    await act(() => vi.advanceTimersByTimeAsync(IMPORT_POLL_STOP_MS + 1000));
    expect(result.current.timedOut).toBe(true);
    const calls = client.apiRequest.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(client.apiRequest.mock.calls.length).toBe(calls);
  });

  it('[FR-126] no request while the polling is disabled', async () => {
    const { wrap } = wrapper();
    renderHook(() => useImportPolling(IMP, false), { wrapper: wrap });
    await act(() => Promise.resolve());
    expect(client.apiRequest).not.toHaveBeenCalled();
  });
});

describe('imports hooks, queries', () => {
  it('[FR-137] the list loads page by page through nextCursor', async () => {
    client.apiRequest
      .mockResolvedValueOnce({ items: [], nextCursor: 'c2' })
      .mockResolvedValueOnce({ items: [] });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useImports({ limit: 20 }), { wrapper: wrap });
    await waitFor(() => expect(result.current.hasNextPage).toBe(true));
    await act(() => result.current.fetchNextPage());
    expect(callsTo('/v1/imports')[1]![0]).toBe('/v1/imports?limit=20&cursor=c2');
  });

  it('[FR-136] [CL-17] page URLs are kept in memory for 4 minutes and refetched after an S3 403', async () => {
    client.apiRequest.mockResolvedValue({ fileId: 'F', pages: [] });
    const { wrap, queryClient } = wrapper();
    const { result } = renderHook(() => useFilePageUrls(IMP, 'F'), { wrapper: wrap });
    await waitFor(() => expect(result.current.data).toBeDefined());
    const options = queryClient.getQueryCache().find({ queryKey: importKeys.pages(IMP, 'F') })
      ?.options as { staleTime?: number; gcTime?: number };
    expect(options.staleTime).toBe(PAGE_URL_STALE_TIME_MS);
    expect(options.gcTime).toBe(PAGE_URL_STALE_TIME_MS);
    expect(PAGE_URL_STALE_TIME_MS).toBe(240_000);
    await act(() => refreshImportPageUrls(queryClient, IMP, 'F'));
    expect(callsTo('/pages')).toHaveLength(2);
  });
});

describe('imports hooks, writes', () => {
  it('[FR-126] submit caches the view and refreshes the dashboard card', async () => {
    client.apiRequest.mockResolvedValue(view('queued'));
    const { wrap, queryClient } = wrapper();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useSubmitImport(), { wrapper: wrap });
    await act(() => result.current.mutateAsync({ importId: IMP, idempotencyKey: 'k' }));
    expect(queryClient.getQueryData(importKeys.detail(IMP))).toMatchObject({ status: 'queued' });
    expect(spy).toHaveBeenCalledWith({ queryKey: dashboardKeys.all });
  });

  it('[FR-132] discard drops the cached import and refreshes the list and the dashboard', async () => {
    client.apiRequest.mockResolvedValue(undefined);
    const { wrap, queryClient } = wrapper();
    queryClient.setQueryData(importKeys.detail(IMP), view('failed'));
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useDiscardImport(), { wrapper: wrap });
    await act(() => result.current.mutateAsync({ importId: IMP, version: 2 }));
    expect(queryClient.getQueryData(importKeys.detail(IMP))).toBeUndefined();
    expect(spy).toHaveBeenCalledWith({ queryKey: importKeys.listAll });
    expect(spy).toHaveBeenCalledWith({ queryKey: dashboardKeys.all });
  });

  it('[FR-143] confirm resolves on 200 and refreshes imports, records, documents, reminders and the rabies status [FR-157]', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client.apiRequest
      .mockResolvedValueOnce({ status: 'confirming' })
      .mockResolvedValueOnce({ status: 'confirmed', createdRecords: 2 });
    const { wrap, queryClient } = wrapper();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useConfirmImport(), { wrapper: wrap });
    let done: Promise<unknown> = Promise.resolve();
    act(() => {
      done = result.current.mutateAsync({ importId: IMP, body: { disc3: true } });
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await act(() => done);
    await waitFor(() => expect(result.current.data).toMatchObject({ status: 'confirmed' }));
    const keys = spy.mock.calls.map((c) =>
      JSON.stringify((c[0] as { queryKey: unknown }).queryKey),
    );
    for (const root of ['"imports"', '"dashboard"', '"records"', '"reminders"', '"rabies"']) {
      expect(
        keys.some((k) => k.startsWith(`[${root}`)),
        root,
      ).toBe(true);
    }
  });

  it('[FR-147] deciding a reminder proposal replaces it in the cached list', async () => {
    const decided = { reminderProposalId: 'RP', decision: 'accepted' };
    client.apiRequest.mockResolvedValue(decided);
    const { wrap, queryClient } = wrapper();
    queryClient.setQueryData(importKeys.reminders(IMP), {
      items: [{ reminderProposalId: 'RP', decision: 'undecided' }],
    });
    const { result } = renderHook(() => useDecideReminderProposal(), { wrapper: wrap });
    await act(() =>
      result.current.mutateAsync({
        importId: IMP,
        reminderProposalId: 'RP',
        body: { decision: 'accepted' },
      }),
    );
    expect(queryClient.getQueryData(importKeys.reminders(IMP))).toEqual({ items: [decided] });
    expect(callsTo('/reminder-proposals/RP')[0]![1]).toMatchObject({ method: 'POST' });
  });
});

describe('imports hooks, proposal autosave', () => {
  it('[FR-144] a burst of edits is sent once, 800 ms after the last one, merged', async () => {
    vi.useFakeTimers();
    client.apiRequest.mockResolvedValue(proposal(2));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useProposalAutosave(IMP), { wrapper: wrap });
    act(() => {
      result.current.save(PROP, 1, { edits: { product: 'A' } });
    });
    await act(() => vi.advanceTimersByTimeAsync(700));
    act(() => {
      result.current.save(PROP, 1, { edits: { batch: 'B' } });
    });
    await act(() => vi.advanceTimersByTimeAsync(799));
    expect(client.apiRequest).not.toHaveBeenCalled();
    expect(result.current.saving).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(1));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.saving).toBe(false);
    expect(client.apiRequest).toHaveBeenCalledTimes(1);
    const [path, init] = client.apiRequest.mock.calls[0] as Call;
    expect(path).toBe(`/v1/imports/${IMP}/proposals/${PROP}`);
    expect(init).toMatchObject({
      method: 'PATCH',
      headers: { 'if-match': '"v1"' },
      body: { edits: { product: 'A', batch: 'B' } },
    });
  });

  it('[FR-144] the next save uses the version of the last answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client.apiRequest.mockResolvedValueOnce(proposal(2)).mockResolvedValueOnce(proposal(3));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useProposalAutosave(IMP, { debounceMs: 10 }), {
      wrapper: wrap,
    });
    act(() => {
      result.current.save(PROP, 1, { decision: 'accepted' });
    });
    await act(() => vi.advanceTimersByTimeAsync(20));
    await waitFor(() => expect(client.apiRequest).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.saving).toBe(false));
    act(() => {
      result.current.save(PROP, 1, { decision: 'rejected' });
    });
    await act(() => vi.advanceTimersByTimeAsync(20));
    await waitFor(() => expect(client.apiRequest).toHaveBeenCalledTimes(2));
    expect((client.apiRequest.mock.calls[1] as Call)[1].headers?.['if-match']).toBe('"v2"');
  });

  it('[FR-144] flush sends the queued patch at once', async () => {
    client.apiRequest.mockResolvedValue(proposal(2));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useProposalAutosave(IMP), { wrapper: wrap });
    act(() => {
      result.current.save(PROP, 1, { acknowledge: ['date'] });
    });
    await act(() => result.current.flush());
    expect(client.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[FR-144] a 409 VERSION_CONFLICT raises the conflict; Overwrite resends my patch on the current version', async () => {
    client.apiRequest
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: 'VERSION_CONFLICT',
          messageKey: 'versionConflict',
          details: { current: { proposalId: PROP, version: 5, decision: 'rejected' } },
        }),
      )
      .mockResolvedValueOnce(proposal(6));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useProposalAutosave(IMP), { wrapper: wrap });
    act(() => {
      result.current.save(PROP, 1, { edits: { product: 'Mine' } });
    });
    await act(() => result.current.flush());
    expect(result.current.conflict).toMatchObject({
      proposalId: PROP,
      mine: { edits: { product: 'Mine' } },
      current: { version: 5 },
    });
    await act(() => result.current.overwriteConflict());
    expect(result.current.conflict).toBeNull();
    const second = client.apiRequest.mock.calls.find(
      (c, i) => i > 0 && (c as Call)[1].method === 'PATCH',
    ) as Call;
    expect(second[1]).toMatchObject({
      headers: { 'if-match': '"v5"' },
      body: { edits: { product: 'Mine' } },
    });
  });

  it('[FR-144] Reload drops my patch and refetches the review', async () => {
    client.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 409, code: 'VERSION_CONFLICT', messageKey: 'versionConflict' }),
    );
    const { wrap, queryClient } = wrapper();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useProposalAutosave(IMP), { wrapper: wrap });
    act(() => {
      result.current.save(PROP, 1, { decision: 'accepted' });
    });
    await act(() => result.current.flush());
    expect(result.current.conflict).not.toBeNull();
    act(() => {
      result.current.reloadConflict();
    });
    expect(result.current.conflict).toBeNull();
    expect(spy).toHaveBeenCalledWith({ queryKey: importKeys.review(IMP) });
    expect(client.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[FR-138] another failure is kept as the error of the proposal, not as a conflict', async () => {
    client.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 409, code: 'ACKNOWLEDGEMENT_REQUIRED', messageKey: 'ack' }),
    );
    const { wrap } = wrapper();
    const { result } = renderHook(() => useProposalAutosave(IMP), { wrapper: wrap });
    act(() => {
      result.current.save(PROP, 1, { decision: 'accepted' });
    });
    await act(() => result.current.flush());
    expect(result.current.conflict).toBeNull();
    expect(result.current.error?.proposalId).toBe(PROP);
  });

  it('[FR-144] leaving the screen sends what is queued', async () => {
    client.apiRequest.mockResolvedValue(proposal(2));
    const { wrap } = wrapper();
    const { result, unmount } = renderHook(() => useProposalAutosave(IMP), { wrapper: wrap });
    act(() => {
      result.current.save(PROP, 1, { decision: 'accepted' });
    });
    unmount();
    await waitFor(() => expect(client.apiRequest).toHaveBeenCalledTimes(1));
  });
});
