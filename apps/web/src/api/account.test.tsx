import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', () => api);

import {
  accountKeys,
  ifMatch,
  useExports,
  useRecordAcceptances,
  useUpdatePreferences,
} from './account.ts';
import { createQueryClient, queryKeys } from './queries.ts';

function wrap(client = createQueryClient()) {
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }): ReactElement => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  };
}

beforeEach(() => api.apiRequest.mockReset());

describe('account hooks', () => {
  it('[FR-016] [US-008] formats If-Match as "v<version>" and sends it on save', async () => {
    expect(ifMatch(7)).toBe('"v7"');
    api.apiRequest.mockResolvedValue({ version: 8 });
    const { wrapper, client } = wrap();
    const { result } = renderHook(() => useUpdatePreferences(), { wrapper });
    result.current.mutate({ version: 7, update: {} as never });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/preferences',
      expect.objectContaining({ method: 'PUT', headers: { 'if-match': '"v7"' } }),
    );
    expect(client.getQueryData(accountKeys.preferences)).toEqual({ version: 8 });
  });

  it('[FR-029] [US-013] recording acceptances invalidates the session', async () => {
    api.apiRequest.mockResolvedValue({ pending: [] });
    const { wrapper, client } = wrap();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useRecordAcceptances(), { wrapper });
    result.current.mutate({ items: [{ docType: 'terms', seq: 2 }] });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(spy).toHaveBeenCalledWith({ queryKey: queryKeys.session });
  });

  it('[FR-021] [US-010] exports query is enabled and returns the list', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    const { wrapper } = wrap();
    const { result } = renderHook(() => useExports(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual({ items: [] }));
  });
});
