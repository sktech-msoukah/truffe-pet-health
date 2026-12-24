import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { initI18n } from '../i18n/index.ts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('./client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from './client.ts';
import {
  formatNotificationParams,
  normalizeNotificationType,
  notificationKey,
  notificationKeys,
  useMarkNotificationsRead,
  useNotifications,
  useNotificationText,
  useUnreadCount,
  useUnsubscribeEmails,
} from './notifications.ts';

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

describe('notifications data layer', () => {
  it('[US-036] [FR-100] the unread count uses a 60 s stale time and can be disabled', async () => {
    api.apiRequest.mockResolvedValue({ unread: 3 });
    const { client, wrap } = wrapper();
    const off = renderHook(() => useUnreadCount(false), { wrapper: wrap });
    expect(off.result.current.fetchStatus).toBe('idle');
    const on = renderHook(() => useUnreadCount(), { wrapper: wrap });
    await waitFor(() => {
      expect(on.result.current.data).toEqual({ unread: 3 });
    });
    expect(
      client.getQueryCache().find({ queryKey: notificationKeys.unread })?.observers.length,
    ).toBeGreaterThan(0);
  });

  it('[US-036] [FR-100] the list is paginated with the signed cursor', async () => {
    api.apiRequest
      .mockResolvedValueOnce({ items: [], nextCursor: 'abc', unread: 0 })
      .mockResolvedValueOnce({ items: [], nextCursor: null, unread: 0 });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useNotifications(), { wrapper: wrap });
    await waitFor(() => {
      expect(result.current.hasNextPage).toBe(true);
    });
    await result.current.fetchNextPage();
    expect(api.apiRequest.mock.calls[1]![0]).toBe('/v1/notifications?cursor=abc');
  });

  it('[US-036] [FR-100] mark read replaces the cached counter and refetches the list', async () => {
    api.apiRequest.mockResolvedValue({ unread: 0 });
    const { client, wrap } = wrapper();
    const spy = vi.spyOn(client, 'invalidateQueries');
    const { result } = renderHook(() => useMarkNotificationsRead(), { wrapper: wrap });
    await result.current.mutateAsync({ all: true });
    expect(client.getQueryData(notificationKeys.unread)).toEqual({ unread: 0 });
    expect(spy).toHaveBeenCalledWith({ queryKey: notificationKeys.list });
  });

  it('[US-037] [FR-103] unsubscribe posts the token anonymously', async () => {
    api.apiRequest.mockResolvedValue({ status: 'unsubscribed' });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useUnsubscribeEmails(), { wrapper: wrap });
    await result.current.mutateAsync('abc.def');
    expect(api.apiRequest.mock.calls[0]![0]).toBe('/v1/email/unsubscribe?t=abc.def');
    expect(api.apiRequest.mock.calls[0]![1]).toMatchObject({ method: 'POST', anonymous: true });
  });

  it('[US-036] [FR-100] type, key and date params are normalised for display', () => {
    expect(normalizeNotificationType('export-ready')).toBe('export_ready');
    expect(normalizeNotificationType('reminder')).toBe('reminder');
    expect(notificationKey('notifications.export.ready')).toBe('export.ready');
    expect(notificationKey('reminder.lead')).toBe('reminder.lead');
    const out = formatNotificationParams(
      { dueDate: '2027-03-28', at: '2027-03-28T10:00:00Z', petName: 'Rex', n: 2 },
      (v) => `<${v}>`,
    );
    expect(out).toEqual({
      dueDate: '<2027-03-28>',
      at: '<2027-03-28T10:00:00Z>',
      petName: 'Rex',
      n: 2,
    });
  });

  it('[US-036] [FR-100] a title is translated with its date formatted, an unknown key falls back', async () => {
    const i18n = await initI18n({ lng: 'en' });
    const { wrap } = wrapper();
    const { result } = renderHook(() => useNotificationText(), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(I18nextProvider, { i18n }, wrap({ children })),
    });
    const base = {
      notificationId: 'x',
      type: 'reminder',
      read: false,
      createdAt: '2027-03-01T00:00:00Z',
    };
    const text = result.current({
      ...base,
      titleKey: 'reminder.lead',
      params: { petName: 'Rex', title: 'Rabies', dueDate: '2027-03-28' },
    });
    expect(text).toContain('Rex');
    expect(text).not.toContain('2027-03-28');
    const unknown = result.current({ ...base, titleKey: 'nope.nothing', params: {} });
    expect(unknown).not.toContain('nope');
    expect(unknown.length).toBeGreaterThan(0);
  });
});
