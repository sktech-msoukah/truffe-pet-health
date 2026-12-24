import { screen } from '@testing-library/react';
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
});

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
    expect(await screen.findByText(/You will no longer receive reminder emails/)).toBeVisible();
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
    expect(await screen.findByText(/Unsubscribing did not work/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/You will no longer receive/)).toBeVisible();
  });
});
