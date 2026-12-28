import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const client = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: client.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { renderWithApp } from '../documents/test-helpers.tsx';
import { FeedbackEntry } from './FeedbackEntry.tsx';
import { screenPattern } from './support.ts';

const CREATED = {
  feedbackId: '01JFFFFFFFFFFFFFFFFFFFFFFF',
  category: 'idea',
  status: 'open',
  createdAt: '2026-12-01T10:00:00Z',
};

async function openDialog(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Send feedback' }));
  await screen.findByRole('dialog', { name: 'Send feedback' });
  return user;
}

beforeEach(() => {
  client.apiRequest.mockReset();
  client.apiRequest.mockResolvedValue(CREATED);
});

describe('FeedbackDialog', () => {
  it('[US-072] [FR-211] 2,500 characters show "The limit is 2,000 characters" and disable Send; axe clean', async () => {
    const { container } = await renderWithApp(<FeedbackEntry />, {
      url: '/app/pets/ABC',
      path: '/app/pets/:petId',
    });
    const user = await openDialog();
    await user.click(screen.getByRole('radio', { name: 'Idea' }));
    await user.click(screen.getByLabelText(/Your feedback/));
    await user.paste('a'.repeat(2500));
    expect(screen.getByText('The limit is 2,000 characters')).toBeInTheDocument();
    expect(screen.getByText('2,500 / 2,000')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-072] [FR-211] keyboard only: open, choose, type, send, thanks, Close returns focus to the entry', async () => {
    await renderWithApp(<FeedbackEntry />, { url: '/app', path: '/app' });
    const user = userEvent.setup();
    const entry = await screen.findByRole('button', { name: 'Send feedback' });
    entry.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Send feedback' });
    // A browser focuses the first control of a modal; jsdom does not, so start from the first radio.
    screen.getByRole('radio', { name: 'Bug' }).focus();
    await user.keyboard('{ArrowRight}'); // Idea
    await user.tab();
    expect(screen.getByLabelText(/Your feedback/)).toHaveFocus();
    await user.keyboard('Export the calendar');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Thank you, your feedback was sent.')).toBeInTheDocument();
    const [path, options] = client.apiRequest.mock.calls[0] as [
      string,
      { body: Record<string, unknown>; headers: Record<string, string> },
    ];
    expect(path).toBe('/v1/feedback');
    expect(options.body).toEqual({
      category: 'idea',
      text: 'Export the calendar',
      context: { screen: '/app' },
    });
    expect(options.headers['idempotency-key']).toBeTruthy();
    const close = screen.getByRole('button', { name: 'Close' });
    expect(close).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(entry).toHaveFocus();
  });

  it('[FR-211] required category and text show text errors and send nothing', async () => {
    await renderWithApp(<FeedbackEntry />);
    const user = await openDialog();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('Choose a category.')).toBeInTheDocument();
    expect(screen.getByText('Enter your feedback.')).toBeInTheDocument();
    expect(client.apiRequest).not.toHaveBeenCalled();
  });

  it('[FR-211] a 429 shows the rate-limit message and keeps the text', async () => {
    client.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 429, code: 'RATE_LIMITED', messageKey: 'errors.rateLimited' }),
    );
    await renderWithApp(<FeedbackEntry />);
    const user = await openDialog();
    await user.click(screen.getByRole('radio', { name: 'Bug' }));
    await user.type(screen.getByLabelText(/Your feedback/), 'Broken');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(
      await screen.findByText('You have sent a lot of feedback. Try again later.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Your feedback/)).toHaveValue('Broken');
  });

  it('[FR-211] offline: the entry is disabled with the explanation and does not open', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await renderWithApp(<FeedbackEntry />);
    const entry = await screen.findByRole('button', { name: 'Send feedback' });
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAccessibleDescription('You are offline. Reconnect to send feedback.');
    await userEvent.click(entry);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('[FR-211] the screen sent is the route pattern, never an id or a query', () => {
    expect(screenPattern('/app/pets/01ABC', { petId: '01ABC' })).toBe('/app/pets/:petid');
    expect(screenPattern('/app/calendar', {})).toBe('/app/calendar');
    expect(screenPattern('/', {})).toBeUndefined(); // the accepted pattern needs one character after the slash
    expect(screenPattern('/app/pets?id=1', {})).toBeUndefined();
  });

  it('[FR-211] (CR-08) a resend of the same body keeps the Idempotency-Key, an edited body gets a new one', async () => {
    client.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        messageKey: 'errors.unavailable',
      }),
    );
    await renderWithApp(<FeedbackEntry />, { url: '/app', path: '/app' });
    const user = await openDialog();
    await user.click(screen.getByRole('radio', { name: 'Idea' }));
    await user.click(screen.getByLabelText(/Your feedback/));
    await user.paste('Export the calendar');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(client.apiRequest).toHaveBeenCalledTimes(1);
    });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(client.apiRequest).toHaveBeenCalledTimes(2);
    });
    await user.type(screen.getByLabelText(/Your feedback/), ' please');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(client.apiRequest).toHaveBeenCalledTimes(3);
    });
    const keys = client.apiRequest.mock.calls.map(
      (c) => (c[1] as { headers: Record<string, string> }).headers['idempotency-key'],
    );
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});
