import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { FeedbackInbox } from './FeedbackInbox.tsx';
import { renderAdmin, session, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const item = (n: number, extra: Record<string, unknown> = {}) => ({
  userId: USER_ID,
  feedbackId: `01JAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`,
  category: 'bug',
  status: 'open',
  createdAt: '2026-12-01T10:00:00Z',
  textPreview: `Problem number ${String(n)}`,
  pagePermission: { state: 'none' },
  ...extra,
});

beforeEach(() => {
  api.apiRequest.mockReset();
});

const render = (roles: ('support' | 'admin' | 'rules-editor')[] = ['support']) =>
  renderAdmin(<FeedbackInbox roles={roles} />, { session: session({ staffRoles: roles }) });

describe('FeedbackInbox', () => {
  it('[US-072] [FR-212] lists feedback with a link per item; axe clean', async () => {
    api.apiRequest.mockResolvedValue({ items: [item(1), item(2)] });
    const { container } = await render();
    expect(await screen.findByRole('link', { name: 'Problem number 1' })).toHaveAttribute(
      'href',
      expect.stringContaining('/admin/feedback/'),
    );
    expect(screen.getByRole('link', { name: 'Problem number 2' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-212] "Load more" follows the cursor; the filters change the query', async () => {
    api.apiRequest.mockResolvedValueOnce({ items: [item(1)], nextCursor: 'c1' });
    const user = userEvent.setup();
    await render();
    await screen.findByRole('link', { name: 'Problem number 1' });
    api.apiRequest.mockResolvedValueOnce({ items: [item(2)] });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'Problem number 2' })).toBeInTheDocument();
    expect(api.apiRequest.mock.calls[1]?.[0]).toContain('cursor=c1');
    api.apiRequest.mockResolvedValue({ items: [] });
    await user.selectOptions(screen.getByLabelText('Category'), 'idea');
    expect(await screen.findByText('No feedback for these filters.')).toBeInTheDocument();
    expect(String(api.apiRequest.mock.lastCall?.[0])).toContain('category=idea');
  });

  it('[US-072] a rules editor only asks for rule errors and has no category filter', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    await render(['rules-editor']);
    expect(await screen.findByText('You can only see and read rule errors.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Category')).not.toBeInTheDocument();
    expect(String(api.apiRequest.mock.calls[0]?.[0])).toContain('category=rule_error');
  });

  it('[FR-212] an error shows a retry', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 500, code: 'UNKNOWN', messageKey: 'unknown' }),
    );
    await render();
    expect(
      await screen.findByText('The feedback could not be loaded. Try again.'),
    ).toBeInTheDocument();
  });
});
