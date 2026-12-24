import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { NotificationSettings } from './NotificationSettings.tsx';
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

const puts = (): {
  headers: Record<string, string>;
  body: { notify: typeof PREFS.notify & { overdueFollowUps?: boolean } };
}[] =>
  api.apiRequest.mock.calls
    .filter(([, init]) => init?.method === 'PUT')
    .map(
      ([, init]) =>
        init as {
          headers: Record<string, string>;
          body: { notify: typeof PREFS.notify & { overdueFollowUps?: boolean } };
        },
    );

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/session') return Promise.resolve(SESSION);
    if (init?.method === 'PUT') return Promise.resolve({ ...PREFS, version: 4 });
    return Promise.resolve(PREFS);
  });
});

describe('NotificationSettings', () => {
  it('[US-008] [FR-017] [NFR-022] renders the switches and lead times without axe violations', async () => {
    const { container } = await renderEn(<NotificationSettings />);
    expect(await screen.findByRole('switch', { name: 'Receive reminders by email' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '7 days before' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '3 days before' })).not.toBeChecked();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-008] [FR-017] a keyboard user toggles a switch and saves', async () => {
    const user = userEvent.setup();
    await renderEn(<NotificationSettings />);
    const digest = await screen.findByRole('switch', { name: 'Weekly summary' });
    digest.focus();
    await user.keyboard(' ');
    expect(digest).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: '3 days before' }));
    await user.click(screen.getByRole('button', { name: 'Save notifications' }));
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();
    expect(puts()[0]?.headers).toEqual({ 'if-match': '"v3"' });
    expect(puts()[0]?.body.notify.weeklyDigest).toBe(true);
    expect(puts()[0]?.body.notify.defaultLeadDays).toEqual([0, 3, 7]);
  });

  it('[US-008] [FR-017] rejects 25:00 with a field error and sends nothing', async () => {
    const user = userEvent.setup();
    await renderEn(<NotificationSettings />);
    const time = await screen.findByLabelText('Sending time');
    await user.clear(time);
    await user.type(time, '25:00');
    await user.click(screen.getByRole('button', { name: 'Save notifications' }));
    expect(await screen.findAllByText(/HH:mm format/)).not.toHaveLength(0);
    expect(time).toHaveAttribute('aria-invalid', 'true');
    expect(puts()).toHaveLength(0);
  });

  it('[US-008] [FR-017] requires at least one lead time', async () => {
    const user = userEvent.setup();
    await renderEn(<NotificationSettings />);
    await user.click(await screen.findByRole('checkbox', { name: '7 days before' }));
    await user.click(screen.getByRole('checkbox', { name: 'On the day' }));
    await user.click(screen.getByRole('button', { name: 'Save notifications' }));
    expect(await screen.findAllByText('Choose at least one reminder time.')).not.toHaveLength(0);
    expect(puts()).toHaveLength(0);
  });

  it('[FR-098] the follow-ups switch is on by default and is saved when turned off', async () => {
    const user = userEvent.setup();
    await renderEn(<NotificationSettings />);
    const follow = await screen.findByRole('switch', { name: 'Overdue follow-ups' });
    expect(follow).toBeChecked();
    await user.click(follow);
    expect(follow).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save notifications' }));
    expect(await screen.findByText('Preferences saved.')).toBeInTheDocument();
    expect(puts()[0]?.body.notify.overdueFollowUps).toBe(false);
  });
});
