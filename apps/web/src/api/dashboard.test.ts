import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from './client.ts';
import { dashboardKeys, useDashboard } from './dashboard.ts';

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    wrap: ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children),
  };
}

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('dashboard data layer', () => {
  it('[US-018] [FR-042] GET /v1/dashboard is validated by the shared schema and cached under its key', async () => {
    const dashboard = {
      today: '2027-03-01',
      pets: [],
      hasArchivedPets: false,
      needsAttention: [],
      upcoming: [],
    };
    api.apiRequest.mockResolvedValue(dashboard);
    const { client, wrap } = wrapper();
    const { result } = renderHook(() => useDashboard(), { wrapper: wrap });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    const [path, options] = api.apiRequest.mock.calls[0]! as [string, { schema?: unknown }];
    expect(path).toBe('/v1/dashboard');
    expect(options.schema).toBeDefined();
    expect(client.getQueryData(dashboardKeys.all)).toEqual(dashboard);
  });

  it('[US-019] the query stays idle while disabled', () => {
    const { wrap } = wrapper();
    renderHook(() => useDashboard(false), { wrapper: wrap });
    expect(api.apiRequest).not.toHaveBeenCalled();
  });
});
