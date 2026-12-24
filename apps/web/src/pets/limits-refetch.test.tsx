// CR-09 [FR-053] [FR-057] [US-020]: "never cache a deny": after LIMIT_REACHED the pet limits are refetched.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { ApiClientError } from '../api/client.ts';
import { useActivePets, useChangePetStatus, useCreatePet } from '../api/pets.ts';

const PET_ID = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const listCalls = (): number =>
  api.apiRequest.mock.calls.filter((c) => String(c[0]).startsWith('/v1/pets?view=active')).length;

function wrapper(): ({ children }: { children: ReactNode }) => ReactElement {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return function Wrapper({ children }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function setup(error: ApiClientError) {
  let limits = { activePets: 4, maxActivePets: 5 };
  api.apiRequest.mockImplementation((path?: string) => {
    if (path?.startsWith('/v1/pets?view=active')) return Promise.resolve({ items: [], limits });
    if (path === undefined) return Promise.resolve(undefined);
    limits = { activePets: 5, maxActivePets: 5 };
    return Promise.reject(error);
  });
  return renderHook(
    () => ({
      list: useActivePets(),
      create: useCreatePet(),
      status: useChangePetStatus(PET_ID),
    }),
    { wrapper: wrapper() },
  );
}

const limitError = (): ApiClientError =>
  new ApiClientError({ status: 409, code: 'LIMIT_REACHED', messageKey: 'x', details: { max: 5 } });

describe('limits are refetched after a deny', () => {
  beforeEach(() => api.apiRequest.mockReset());

  it('[FR-057] create refused with LIMIT_REACHED refetches the list limits', async () => {
    const { result } = setup(limitError());
    await waitFor(() => {
      expect(result.current.list.data?.limits.activePets).toBe(4);
    });
    result.current.create.mutate({
      body: { name: 'Milo', species: 'cat' },
      idempotencyKey: 'abcdefgh12345',
    });
    await waitFor(() => {
      expect(result.current.list.data?.limits.activePets).toBe(5);
    });
    expect(listCalls()).toBe(2);
  });

  it('[FR-054] reactivation refused with LIMIT_REACHED refetches the list limits', async () => {
    const { result } = setup(limitError());
    await waitFor(() => {
      expect(result.current.list.data).toBeDefined();
    });
    result.current.status.mutate({ version: 1, status: 'active' });
    await waitFor(() => {
      expect(listCalls()).toBe(2);
    });
  });

  it('another error does not refetch the limits', async () => {
    const { result } = setup(new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'x' }));
    await waitFor(() => {
      expect(result.current.list.data).toBeDefined();
    });
    result.current.create.mutate({
      body: { name: 'Milo', species: 'cat' },
      idempotencyKey: 'abcdefgh12345',
    });
    await waitFor(() => {
      expect(result.current.create.isError).toBe(true);
    });
    expect(listCalls()).toBe(1);
  });
});
