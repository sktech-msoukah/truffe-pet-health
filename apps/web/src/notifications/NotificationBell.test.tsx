import { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react';
import { Link, useNavigate } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notificationKeys } from '../api/notifications.ts';
import { renderApp } from './notifications-test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { NotificationBell } from './NotificationBell.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});

function Go(): React.ReactElement {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => {
        void navigate('/other');
      }}
    >
      go
    </button>
  );
}

describe('NotificationBell', () => {
  it('[US-036] [FR-100] names the count in the accessible name and links to the centre', async () => {
    api.apiRequest.mockResolvedValue({ unread: 3 });
    await renderApp(<NotificationBell />);
    const link = await screen.findByRole('link', { name: 'Notifications, 3 unread' });
    expect(link).toHaveAttribute('href', '/app/notifications');
  });

  it('[US-036] [FR-100] has the plain name when nothing is unread, without announcing on load', async () => {
    api.apiRequest.mockResolvedValue({ unread: 0 });
    await renderApp(<NotificationBell />);
    expect(await screen.findByRole('link', { name: 'Notifications' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('[US-036] [FR-100] announces a changed count politely', async () => {
    api.apiRequest.mockResolvedValue({ unread: 1 });
    const { client } = await renderApp(<NotificationBell />);
    await screen.findByRole('link', { name: 'Notifications, 1 unread' });
    api.apiRequest.mockResolvedValue({ unread: 2 });
    await act(async () => {
      await client.invalidateQueries({ queryKey: notificationKeys.unread });
    });
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Notifications, 2 unread');
    });
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
  });

  it('[US-036] [FR-100] refetches on route change only when stale, never on an interval', async () => {
    api.apiRequest.mockResolvedValue({ unread: 1 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await renderApp(
      <>
        <NotificationBell />
        <Go />
        <Link to="/x">x</Link>
      </>,
      { client },
    );
    await screen.findByRole('link', { name: 'Notifications, 1 unread' });
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    // Fresh (staleTime 60 s): a route change does not refetch.
    act(() => {
      screen.getByRole('button', { name: 'go' }).click();
    });
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    // Stale: the next route change refetches.
    client.getQueryCache().find({ queryKey: notificationKeys.unread })?.invalidate();
    api.apiRequest.mockClear();
    act(() => {
      screen.getByRole('link', { name: 'x' }).click();
    });
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalledTimes(1);
    });
    expect(client.getQueryDefaults(notificationKeys.unread).refetchInterval).toBeUndefined();
  });
});
