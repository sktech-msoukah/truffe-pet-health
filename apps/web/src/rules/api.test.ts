import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import {
  fetchPublicRules,
  fetchRabiesStatus,
  rabiesKeys,
  useRabiesStatus,
  usePublicRules,
} from './api.ts';

const PET = '01P99999999999999999999999';

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}
const newClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => client.apiRequest.mockReset());

describe('rules api', () => {
  it('[FR-152] gets /v1/pets/{petId}/rabies-status without a date by default', async () => {
    client.apiRequest.mockResolvedValue({});
    await fetchRabiesStatus(PET);
    expect(client.apiRequest.mock.calls[0]?.[0]).toBe(`/v1/pets/${PET}/rabies-status`);
  });

  it('[FR-154] sends the evaluation date as a query parameter', async () => {
    client.apiRequest.mockResolvedValue({});
    await fetchRabiesStatus(PET, '2026-11-28');
    expect(client.apiRequest.mock.calls[0]?.[0]).toBe(
      `/v1/pets/${PET}/rabies-status?date=2026-11-28`,
    );
  });

  it('[FR-168] public rules are fetched anonymously with the language', async () => {
    client.apiRequest.mockResolvedValue({ status: 'not_published', packId: 'p' });
    await fetchPublicRules('en');
    const [path, options] = client.apiRequest.mock.calls[0] as [string, { anonymous: boolean }];
    expect(path).toBe('/v1/public/rules?lang=en');
    expect(options.anonymous).toBe(true);
  });

  it('[FR-154] useRabiesStatus keys by pet and date, and stays idle without a pet', async () => {
    const qc = newClient();
    client.apiRequest.mockResolvedValue({ status: 'unknown' });
    const idle = renderHook(() => useRabiesStatus(undefined), { wrapper: wrapper(qc) });
    expect(idle.result.current.fetchStatus).toBe('idle');
    const { result } = renderHook(() => useRabiesStatus(PET, '2026-12-01'), {
      wrapper: wrapper(qc),
    });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(qc.getQueryData(rabiesKeys.status(PET, '2026-12-01'))).toEqual({ status: 'unknown' });
    expect(client.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[FR-168] usePublicRules returns the page for the language', async () => {
    client.apiRequest.mockResolvedValue({ status: 'not_published', packId: 'p' });
    const { result } = renderHook(() => usePublicRules('fr'), { wrapper: wrapper(newClient()) });
    await waitFor(() => expect(result.current.data?.status).toBe('not_published'));
  });
});
