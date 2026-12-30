import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import { ApiClientError } from './client.ts';
import type * as ClientModule from './client.ts';
import { petErrorState, newIdempotencyKey, uploadPetPhoto } from './pets.ts';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PHOTO = '01JAAAAAAAAAAAAAAAAAAAAAAA';
const slot = {
  photoId: PHOTO,
  upload: { url: 'https://s3.example/upload', fields: { key: 'k', 'Content-Type': 'image/png' } },
  expiresAt: '2030-01-01T00:00:00Z',
};
const file = new File([new Uint8Array(10)], 'a.png', { type: 'image/png' });

beforeEach(() => {
  api.apiRequest.mockReset();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 204 }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('pets data layer', () => {
  it('[US-020] [FR-039] Idempotency-Key is valid for the contract and the hook reuses it on retry', async () => {
    expect(newIdempotencyKey()).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    const { renderHook } = await import('@testing-library/react');
    const { useIdempotencyKey } = await import('./pets.ts');
    const { result } = renderHook(() => useIdempotencyKey());
    const first = result.current.current();
    expect(result.current.current()).toBe(first);
    result.current.renew();
    expect(result.current.current()).not.toBe(first);
  });

  it('[US-020] [FR-039] maps the 409 codes to UI states', () => {
    const err = (code: ApiClientError['code'], details?: Record<string, unknown>) =>
      new ApiClientError({ status: 409, code, messageKey: 'x', ...(details ? { details } : {}) });
    expect(petErrorState(err('VERSION_CONFLICT', { current: { version: 4 } }))).toEqual({
      kind: 'version_conflict',
      current: { version: 4 },
    });
    expect(petErrorState(err('RESOURCE_READ_ONLY'))).toEqual({ kind: 'read_only' });
    expect(petErrorState(err('LIMIT_REACHED', { max: 20 }))).toEqual({
      kind: 'limit_reached',
      max: 20,
    });
  });

  it('[US-020] [FR-056] uploads fields first then the file, and returns the ready photo', async () => {
    const photo = { photoId: PHOTO, rev: 1 };
    api.apiRequest
      .mockResolvedValueOnce(slot)
      .mockResolvedValueOnce({ photoId: PHOTO, status: 'ready', photo });
    vi.useFakeTimers();
    const promise = uploadPetPhoto(PET, file, { left: 0, top: 0, size: 1 });
    await vi.advanceTimersByTimeAsync(2000);
    await expect(promise).resolves.toEqual({ outcome: 'ready', photo });
    expect(api.apiRequest.mock.calls[0]?.[1]).toMatchObject({
      body: { contentType: 'image/png', sizeBytes: 10, crop: { left: 0, top: 0, size: 1 } },
    });
    const body = vi.mocked(fetch).mock.calls[0]?.[1]?.body as FormData;
    expect([...body.keys()]).toEqual(['key', 'Content-Type', 'file']);
  });

  it('[US-020] [FR-056] [NFR-002] the poll stops at 120 s with a "still processing" outcome', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/uploads') ? slot : { photoId: PHOTO, status: 'processing' }),
    );
    vi.useFakeTimers();
    const promise = uploadPetPhoto(PET, file);
    await vi.advanceTimersByTimeAsync(130_000);
    await expect(promise).resolves.toEqual({ outcome: 'processing', photoId: PHOTO });
    expect(api.apiRequest).toHaveBeenCalledTimes(1 + 60);
  });

  it('[US-020] [FR-056] aborting (unmount) stops the poll', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      Promise.resolve(path.endsWith('/uploads') ? slot : { photoId: PHOTO, status: 'pending' }),
    );
    vi.useFakeTimers();
    const controller = new AbortController();
    const promise = uploadPetPhoto(PET, file, undefined, { signal: controller.signal });
    const assertion = expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(4000);
    controller.abort();
    await assertion;
    const calls = api.apiRequest.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.apiRequest.mock.calls.length).toBe(calls);
  });

  it('[US-020] [FR-056] refuses a file over 10 MB or of another type without any request', async () => {
    const big = new File([new Uint8Array(1)], 'b.png', { type: 'image/png' });
    Object.defineProperty(big, 'size', { value: 10_485_761 });
    await expect(uploadPetPhoto(PET, big)).resolves.toEqual({
      outcome: 'rejected',
      reason: 'too_large',
    });
    await expect(
      uploadPetPhoto(PET, new File(['x'], 'a.pdf', { type: 'application/pdf' })),
    ).resolves.toEqual({ outcome: 'rejected', reason: 'unsupported_type' });
    expect(api.apiRequest).not.toHaveBeenCalled();
  });
});

describe('identification writes refresh the rabies status (CR-02)', () => {
  it('[FR-157] PUT and DELETE invalidate the pet rabies status and the dashboard', async () => {
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { renderHook, act } = await import('@testing-library/react');
    const { createElement } = await import('react');
    const { usePutIdentification, useDeleteIdentification } = await import('./pets.ts');
    const { rabiesKeys } = await import('../rules/api.ts');
    const { dashboardKeys } = await import('./dashboard.ts');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    api.apiRequest.mockResolvedValue(undefined);
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    const put = renderHook(() => usePutIdentification(PET), { wrapper: wrap });
    await act(() =>
      put.result.current.mutateAsync({ identification: {} as never }).catch(() => undefined),
    );
    const del = renderHook(() => useDeleteIdentification(PET), { wrapper: wrap });
    await act(() => del.result.current.mutateAsync({ version: 1 }));
    const keys = spy.mock.calls.map((c) => (c[0] as { queryKey: unknown }).queryKey);
    expect(
      keys.filter((k) => JSON.stringify(k) === JSON.stringify(rabiesKeys.forPet(PET))),
    ).toHaveLength(2);
    expect(
      keys.filter((k) => JSON.stringify(k) === JSON.stringify(dashboardKeys.all)),
    ).toHaveLength(2);
  });
});
