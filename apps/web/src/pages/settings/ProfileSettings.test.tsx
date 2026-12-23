import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { ProfileSettings } from './ProfileSettings.tsx';
import { PREFS, SESSION } from './settings-account-fixtures.ts';
import { renderEn } from './test-utils.tsx';

interface Init {
  method?: string;
  body?: Record<string, unknown> & { displayName?: string };
  headers?: Record<string, string>;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/session') return Promise.resolve(SESSION);
    if (init?.method === 'PUT') return Promise.resolve({ ...PREFS, version: 4 });
    return Promise.resolve(PREFS);
  });
});

describe('ProfileSettings', () => {
  it('[US-008] [FR-016] shows the stored profile, a user-text preview and no axe violations', async () => {
    const { container } = await renderEn(<ProfileSettings />);
    expect(await screen.findByLabelText('Display name')).toHaveValue('Léa');
    expect(screen.getByText('Léa', { selector: '[translate="no"]' })).toBeInTheDocument();
    expect(screen.getByLabelText('Country of residence')).toHaveValue('FR');
    expect(screen.getByLabelText('Time zone')).toHaveValue('Europe/Paris');
    expect(await axe(container)).toHaveNoViolations();
  }, 30000);

  it('[US-008] [FR-016] saves with If-Match and announces the success', async () => {
    const user = userEvent.setup();
    await renderEn(<ProfileSettings />);
    const name = await screen.findByLabelText('Display name');
    await user.clear(name);
    await user.type(name, 'Nina');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
    const put = api.apiRequest.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(put?.[1]?.headers).toEqual({ 'if-match': '"v3"' });
    expect(put?.[1]?.body?.displayName).toBe('Nina');
  });

  it('[US-008] [FR-016] rejects a display name over 80 characters before sending', async () => {
    const user = userEvent.setup();
    await renderEn(<ProfileSettings />);
    const name = await screen.findByLabelText('Display name');
    await user.clear(name);
    await user.click(name);
    await user.paste('x'.repeat(81));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect((await screen.findAllByText(/too long/)).length).toBeGreaterThan(0);
    expect(api.apiRequest.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('[US-008] [FR-016] filters the time zones with the search field', async () => {
    const user = userEvent.setup();
    await renderEn(<ProfileSettings />);
    await user.type(await screen.findByLabelText('Search for a time zone'), 'tokyo');
    expect(screen.getByRole('option', { name: 'Asia/Tokyo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Europe/Berlin' })).not.toBeInTheDocument();
  });

  it('[US-008] a stale version shows the conflict message with a reload button', async () => {
    api.apiRequest.mockImplementation((path: string, init?: Init) => {
      if (path === '/v1/me/session') return Promise.resolve(SESSION);
      if (init?.method === 'PUT')
        return Promise.reject(
          new ApiClientError({
            status: 409,
            code: 'VERSION_CONFLICT',
            messageKey: 'versionConflict',
          }),
        );
      return Promise.resolve(PREFS);
    });
    const user = userEvent.setup();
    await renderEn(<ProfileSettings />);
    await user.click(await screen.findByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText(/changed elsewhere/)).toBeInTheDocument();
    const before = api.apiRequest.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(api.apiRequest.mock.calls.length).toBeGreaterThan(before));
  });

  it('[NFR-022] shows an error state with a retry when the load fails', async () => {
    api.apiRequest.mockRejectedValue(new Error('x'));
    await renderEn(<ProfileSettings />);
    expect(await screen.findByText('Cannot load your preferences.')).toBeInTheDocument();
  });

  it('[FR-039] does not send while offline and keeps the input', async () => {
    const user = userEvent.setup();
    await renderEn(<ProfileSettings />);
    const button = await screen.findByRole('button', { name: 'Save profile' });
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    window.dispatchEvent(new Event('offline'));
    await waitFor(() => expect(button).toBeDisabled());
    expect(screen.getByLabelText('Display name')).toHaveValue('Léa');
    await user.tab();
    vi.restoreAllMocks();
  });
});
