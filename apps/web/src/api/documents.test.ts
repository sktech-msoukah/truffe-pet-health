import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from './client.ts';
import { ApiClientError } from './client.ts';
import {
  documentKeys,
  pollDelay,
  postToPresigned,
  S3UploadError,
  useDeleteDocument,
  useDocumentPolling,
  useDocuments,
  useLinkDocument,
  useRequestUploads,
  useUpdateDocument,
  useViewerUrls,
  URL_STALE_TIME_MS,
} from './documents.ts';

const DOC = '01JAAAAAAAAAAAAAAAAAAAAAAA';
const DOC2 = '01JAAAAAAAAAAAAAAAAAAAAAAB';
const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const REC = '01JBBBBBBBBBBBBBBBBBBBBBBB';

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    wrap: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  };
}
type Call = [string, { method?: string; headers?: Record<string, string>; body?: unknown }];
const lastCall = (): Call => api.apiRequest.mock.calls.at(-1)! as Call;
const item = (docId: string, status: string) => ({ docId, status });

beforeEach(() => {
  api.apiRequest.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('documents data layer', () => {
  it('[FR-114] [CL-04] the polling schedule is 2 s, then 5 s after 30 s, then stops at 3 minutes', () => {
    expect(pollDelay(0)).toBe(2000);
    expect(pollDelay(29_999)).toBe(2000);
    expect(pollDelay(30_000)).toBe(5000);
    expect(pollDelay(179_999)).toBe(5000);
    expect(pollDelay(180_000)).toBe(false);
  });

  it('[FR-114] [CL-04] an id missing from ?ids= stays pending; a settled answer stops the polling', async () => {
    api.apiRequest.mockResolvedValue({ items: [item(DOC, 'available')] });
    const { wrap } = wrapper();
    const ids = [DOC, DOC2];
    const { result } = renderHook(() => useDocumentPolling(ids), { wrapper: wrap });
    await waitFor(() => {
      expect(result.current.byId.size).toBe(1);
    });
    expect(result.current.pendingIds).toEqual([DOC2]);
    expect(result.current.done).toBe(false);
    expect(lastCall()[0]).toBe(`/v1/documents?ids=${DOC}%2C${DOC2}`);
  });

  it('[FR-114] [CL-04] done once every id is settled, and nothing is requested without ids', async () => {
    api.apiRequest.mockResolvedValue({
      items: [item(DOC, 'available'), item(DOC2, 'rejected')],
    });
    const { wrap } = wrapper();
    const ids = [DOC, DOC2];
    const { result } = renderHook(() => useDocumentPolling(ids), { wrapper: wrap });
    await waitFor(() => {
      expect(result.current.done).toBe(true);
    });
    expect(result.current.timedOut).toBe(false);
    api.apiRequest.mockClear();
    const none = renderHook(() => useDocumentPolling([]), { wrapper: wrap });
    expect(none.result.current.done).toBe(false);
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-114] [CL-04] after 3 minutes with a document still processing, timedOut is set', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.apiRequest.mockResolvedValue({ items: [item(DOC, 'processing')] });
    const { wrap } = wrapper();
    const ids = [DOC];
    const { result } = renderHook(() => useDocumentPolling(ids), { wrapper: wrap });
    await vi.advanceTimersByTimeAsync(1000);
    expect(result.current.timedOut).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(result.current.timedOut).toBe(true);
    expect(result.current.pendingIds).toEqual([DOC]);
  });

  it('[FR-114] the list sends the pet, the types and the signed cursor', async () => {
    api.apiRequest
      .mockResolvedValueOnce({ items: [], nextCursor: 'abc' })
      .mockResolvedValueOnce({ items: [] });
    const { wrap } = wrapper();
    const { result } = renderHook(
      () => useDocuments({ petId: PET, types: ['invoice', 'prescription'], limit: 20 }),
      { wrapper: wrap },
    );
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(lastCall()[0]).toBe(`/v1/documents?petId=${PET}&types=invoice%2Cprescription&limit=20`);
    await act(async () => {
      await result.current.fetchNextPage();
    });
    expect(lastCall()[0]).toContain('cursor=abc');
  });

  it('[FR-114] the upload request carries one Idempotency-Key and refreshes the usage', async () => {
    api.apiRequest.mockResolvedValue({ documents: [], usage: { usedBytes: 1, quotaBytes: 2 } });
    const { wrap, client } = wrapper();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useRequestUploads(), { wrapper: wrap });
    await act(async () => {
      await result.current.mutateAsync({ body: { files: [] }, idempotencyKey: 'k'.repeat(36) });
    });
    const [path, opts] = lastCall();
    expect(path).toBe('/v1/documents/uploads');
    expect(opts.method).toBe('POST');
    expect(opts.headers?.['idempotency-key']).toBe('k'.repeat(36));
    expect(spy).toHaveBeenCalledWith({ queryKey: documentKeys.usage });
  });

  it('[FR-116] the view URLs are cached for 4 minutes', async () => {
    api.apiRequest.mockResolvedValue({});
    const { wrap, client } = wrapper();
    renderHook(() => useViewerUrls(DOC), { wrapper: wrap });
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalled();
    });
    expect(URL_STALE_TIME_MS).toBe(240_000);
    expect(client.getQueryCache().find({ queryKey: documentKeys.view(DOC) })).toBeDefined();
    expect(lastCall()[0]).toBe(`/v1/documents/${DOC}/view`);
  });

  it('[FR-116] a patch sends If-Match from the version', async () => {
    api.apiRequest.mockResolvedValue({ docId: DOC, linkedRecords: [] });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useUpdateDocument(), { wrapper: wrap });
    await act(async () => {
      await result.current.mutateAsync({ docId: DOC, version: 3, patch: { title: 'x' } });
    });
    const [path, opts] = lastCall();
    expect(path).toBe(`/v1/documents/${DOC}`);
    expect(opts.method).toBe('PATCH');
    expect(opts.headers?.['if-match']).toBe('"v3"');
  });

  it('[FR-118] a delete sends If-Match, and a resume of a deleting document sends none', async () => {
    api.apiRequest.mockResolvedValue(undefined);
    const { wrap } = wrapper();
    const { result } = renderHook(() => useDeleteDocument(), { wrapper: wrap });
    await act(async () => {
      await result.current.mutateAsync({ docId: DOC, version: 2 });
    });
    expect(lastCall()[1].headers?.['if-match']).toBe('"v2"');
    await act(async () => {
      await result.current.mutateAsync({ docId: DOC });
    });
    expect(lastCall()[1].method).toBe('DELETE');
    expect(lastCall()[1].headers).toBeUndefined();
  });

  const busy503 = (retryAfterSeconds?: number) =>
    new ApiClientError({
      status: 503,
      code: 'UNKNOWN',
      messageKey: 'unknown',
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    });

  it('[FR-118] MINOR-5 a delete answered 503 + Retry-After is resumed without If-Match, at most 3 times', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.apiRequest
      .mockRejectedValueOnce(busy503(2))
      .mockRejectedValueOnce(busy503(1))
      .mockResolvedValueOnce(undefined);
    const { wrap } = wrapper();
    const { result } = renderHook(() => useDeleteDocument(), { wrapper: wrap });
    let done = false;
    const run = act(async () => {
      await result.current.mutateAsync({ docId: DOC, version: 2 });
      done = true;
    });
    await vi.advanceTimersByTimeAsync(1500);
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.apiRequest).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1500);
    await run;
    expect(done).toBe(true);
    expect(api.apiRequest).toHaveBeenCalledTimes(3);
    expect((api.apiRequest.mock.calls[0] as Call)[1].headers?.['if-match']).toBe('"v2"');
    expect((api.apiRequest.mock.calls[1] as Call)[1].headers).toBeUndefined();
  });

  it('[FR-118] MINOR-5 after 3 resumes the 503 is shown; no header or another status is not retried', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.apiRequest.mockRejectedValue(busy503(1));
    const { wrap } = wrapper();
    const { result } = renderHook(() => useDeleteDocument(), { wrapper: wrap });
    let failure: unknown;
    const run = act(async () => {
      await result.current.mutateAsync({ docId: DOC, version: 2 }).catch((e: unknown) => {
        failure = e;
      });
    });
    await vi.advanceTimersByTimeAsync(5000);
    await run;
    expect(api.apiRequest).toHaveBeenCalledTimes(4);
    expect(failure).toBeInstanceOf(ApiClientError);
    api.apiRequest.mockReset();
    api.apiRequest.mockRejectedValue(busy503());
    await act(async () => {
      await result.current.mutateAsync({ docId: DOC }).catch(() => undefined);
    });
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[FR-114] MINOR-6 after 3 minutes `ended` is set although one id is still pending', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.apiRequest.mockResolvedValue({ items: [item(DOC, 'available'), item(DOC2, 'processing')] });
    const { wrap } = wrapper();
    const ids = [DOC, DOC2];
    const { result } = renderHook(() => useDocumentPolling(ids), { wrapper: wrap });
    await vi.advanceTimersByTimeAsync(1000);
    expect(result.current.ended).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(result.current.ended).toBe(true);
    expect(result.current.done).toBe(false);
    expect(result.current.pendingIds).toEqual([DOC2]);
  });

  it('[FR-117] linking PUTs the record document path and refreshes the record and the document', async () => {
    api.apiRequest.mockResolvedValue({});
    const { wrap, client } = wrapper();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useLinkDocument(), { wrapper: wrap });
    await act(async () => {
      await result.current
        .mutateAsync({ petId: PET, recordId: REC, docId: DOC })
        .catch(() => undefined);
    });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/records/${REC}/documents/${DOC}`);
    expect(lastCall()[1].method).toBe('PUT');
    expect(spy).toHaveBeenCalledWith({ queryKey: documentKeys.detail(DOC) });
  });
});

describe('postToPresigned', () => {
  class FakeXhr {
    static last: FakeXhr;
    status = 204;
    upload: { onprogress?: (e: unknown) => void } = {};
    onload?: () => void;
    onerror?: () => void;
    onabort?: () => void;
    method = '';
    url = '';
    body: FormData | undefined;
    constructor() {
      FakeXhr.last = this;
    }
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    send(body: FormData) {
      this.body = body;
    }
    abort() {
      this.onabort?.();
    }
  }
  beforeEach(() => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const upload = {
    url: 'https://bucket.s3.eu-west-1.amazonaws.com/',
    fields: { key: 'uploads/u/docs/d', 'Content-Type': 'image/png' },
    expiresAt: '2026-12-26T10:10:00Z',
  };

  it('[FR-114] posts the fields first and the file last, reports progress, no credentials', async () => {
    const progress: number[] = [];
    const p = postToPresigned(upload, new Blob(['abc']), { onProgress: (f) => progress.push(f) });
    const x = FakeXhr.last;
    x.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 4 });
    x.onload?.();
    await p;
    expect(x.method).toBe('POST');
    expect(x.url).toBe(upload.url);
    expect([...(x.body?.keys() ?? [])]).toEqual(['key', 'Content-Type', 'file']);
    expect(progress).toEqual([0.25, 1]);
  });

  it('[FR-114] an S3 refusal or a network error becomes an S3UploadError', async () => {
    const p1 = postToPresigned(upload, new Blob(['a']));
    FakeXhr.last.status = 403;
    FakeXhr.last.onload?.();
    await expect(p1).rejects.toMatchObject({ kind: 'rejected', status: 403 });
    const p2 = postToPresigned(upload, new Blob(['a']));
    FakeXhr.last.onerror?.();
    await expect(p2).rejects.toBeInstanceOf(S3UploadError);
  });
});
