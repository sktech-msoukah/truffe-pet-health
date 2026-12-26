import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from './client.ts';
import {
  contactKeys,
  useContacts,
  useCreateContact,
  useDeleteContact,
  useSetPrimaryVet,
  useUpdateContact,
} from './contacts.ts';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const CON = '01JCCCCCCCCCCCCCCCCCCCCCCC';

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

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('contacts data layer', () => {
  it('[FR-174] lists the contacts', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useContacts(), { wrapper: wrap });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    expect(lastCall()[0]).toBe('/v1/contacts');
  });

  it('[US-058] create sends the Idempotency-Key and refreshes the list', async () => {
    api.apiRequest.mockResolvedValue({ contactId: CON });
    const { wrap, client } = wrapper();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useCreateContact(), { wrapper: wrap });
    await act(async () => {
      await result.current.mutateAsync({
        body: { clinicName: 'Clinique', emergency: false },
        idempotencyKey: 'k'.repeat(36),
      });
    });
    expect(lastCall()[0]).toBe('/v1/contacts');
    expect(lastCall()[1].method).toBe('POST');
    expect(lastCall()[1].headers?.['idempotency-key']).toBe('k'.repeat(36));
    expect(spy).toHaveBeenCalledWith({ queryKey: contactKeys.list });
  });

  it('[US-058] patch and delete send If-Match from the version', async () => {
    api.apiRequest.mockResolvedValue({ contactId: CON });
    const { wrap } = wrapper();
    const upd = renderHook(() => useUpdateContact(), { wrapper: wrap });
    await act(async () => {
      await upd.result.current.mutateAsync({ contactId: CON, version: 4, patch: { notes: 'x' } });
    });
    expect(lastCall()[1].method).toBe('PATCH');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v4"');
    api.apiRequest.mockResolvedValue(undefined);
    const del = renderHook(() => useDeleteContact(), { wrapper: wrap });
    await act(async () => {
      await del.result.current.mutateAsync({ contactId: CON, version: 5 });
    });
    expect(lastCall()[0]).toBe(`/v1/contacts/${CON}`);
    expect(lastCall()[1].method).toBe('DELETE');
    expect(lastCall()[1].headers?.['if-match']).toBe('"v5"');
  });

  it('[FR-174] the primary vet is set with a contact id and cleared with null', async () => {
    api.apiRequest.mockResolvedValue({ petId: PET });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useSetPrimaryVet(), { wrapper: wrap });
    await act(async () => {
      await result.current.mutateAsync({ petId: PET, contactId: CON });
    });
    expect(lastCall()[0]).toBe(`/v1/pets/${PET}/primary-vet`);
    expect(lastCall()[1].body).toEqual({ contactId: CON });
    await act(async () => {
      await result.current.mutateAsync({ petId: PET, contactId: null });
    });
    expect(lastCall()[1].body).toEqual({ contactId: null });
  });
});
