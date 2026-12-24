import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderApp } from '../notifications/notifications-test-utils.tsx';

interface Init {
  method?: string;
  anonymous?: boolean;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { readUnsubscribeToken, UnsubscribePage } from './UnsubscribePage.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});
afterEach(() => {
  window.location.hash = '';
  vi.restoreAllMocks();
});

const SLOW = { timeout: 4000 };

describe('UnsubscribePage', () => {
  it('[US-037] [FR-103] reads the token from the fragment', () => {
    expect(readUnsubscribeToken('#t=abc.def')).toBe('abc.def');
    expect(readUnsubscribeToken('')).toBeNull();
    expect(readUnsubscribeToken('#t=')).toBeNull();
  });

  it('[US-037] [FR-103] posts once on load, anonymously, then confirms with a preferences link', async () => {
    window.location.hash = '#t=abc.def';
    api.apiRequest.mockResolvedValue({ status: 'unsubscribed' });
    const { container } = await renderApp(<UnsubscribePage />);
    expect(
      await screen.findByText(/You will no longer receive reminder emails/, undefined, SLOW),
    ).toBeVisible();
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    const [path, init] = api.apiRequest.mock.calls[0] ?? [];
    expect(path).toBe('/v1/email/unsubscribe?t=abc.def');
    expect(init).toMatchObject({ method: 'POST', anonymous: true });
    expect(
      screen.getByRole('link', { name: 'Manage my notification preferences' }),
    ).toHaveAttribute('href', '/app/settings/notifications');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-037] [FR-103] shows the invalid state without a call when the token is missing', async () => {
    await renderApp(<UnsubscribePage />);
    expect(await screen.findByText(/not valid/)).toBeVisible();
    expect(api.apiRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Manage my notification preferences' })).toBeVisible();
  });

  it('[US-037] [FR-103] shows an error and retries', async () => {
    const user = userEvent.setup();
    window.location.hash = '#t=abc.def';
    api.apiRequest.mockRejectedValueOnce(new Error('x'));
    api.apiRequest.mockResolvedValue({ status: 'unsubscribed' });
    await renderApp(<UnsubscribePage />);
    expect(await screen.findByText(/Unsubscribing did not work/, undefined, SLOW)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/You will no longer receive/, undefined, SLOW)).toBeVisible();
  });

  it('[US-037] [FR-103] [S-9] removes the token from the address bar and keeps the path', async () => {
    window.history.replaceState(null, '', '/email/unsubscribe?x=1#t=abc.def');
    api.apiRequest.mockResolvedValue({ status: 'unsubscribed' });
    await renderApp(<UnsubscribePage />);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname + window.location.search).toBe('/email/unsubscribe?x=1');
    expect(await screen.findByText(/You will no longer receive/, undefined, SLOW)).toBeVisible();
    expect(api.apiRequest.mock.calls[0]?.[0]).toBe('/v1/email/unsubscribe?t=abc.def');
    window.history.replaceState(null, '', '/');
  });

  it('[US-037] [FR-103] [S-9] does not post while the tab is hidden, then posts once it is visible', async () => {
    let state: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    window.location.hash = '#t=abc.def';
    api.apiRequest.mockResolvedValue({ status: 'unsubscribed' });
    await renderApp(<UnsubscribePage />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1300));
    });
    expect(api.apiRequest).not.toHaveBeenCalled();
    state = 'visible';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText(/You will no longer receive/, undefined, SLOW)).toBeVisible();
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
  });
});
