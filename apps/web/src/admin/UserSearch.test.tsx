import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { UserSearch } from './UserSearch.tsx';
import { renderAdmin, userMetadata, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('UserSearch', () => {
  it('[FR-191] [US-065] exact email field without autocomplete; success opens the detail page', async () => {
    api.apiRequest.mockResolvedValue(userMetadata());
    const user = userEvent.setup();
    const { container } = await renderAdmin(<UserSearch />);
    const field = screen.getByLabelText('Search for a user');
    expect(field).toHaveAttribute('autocomplete', 'off');
    expect(await axe(container)).toHaveNoViolations();
    await user.type(field, 'Owner@Example.com');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('DETAIL PAGE')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/admin/users/search',
      expect.objectContaining({ method: 'POST', body: { email: 'owner@example.com' } }),
    );
    expect(USER_ID).toBeTruthy();
  });

  it('[FR-191] an invalid email shows a field error and sends nothing', async () => {
    const user = userEvent.setup();
    await renderAdmin(<UserSearch />);
    await user.type(screen.getByLabelText('Search for a user'), 'nope');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(await screen.findByText('Enter a valid email address.')).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[US-065] a 404 shows the no-result message', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' }),
    );
    const user = userEvent.setup();
    await renderAdmin(<UserSearch />);
    await user.type(screen.getByLabelText('Search for a user'), 'a@b.co');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(screen.getByText('No user found.')).toBeInTheDocument());
  });
});
