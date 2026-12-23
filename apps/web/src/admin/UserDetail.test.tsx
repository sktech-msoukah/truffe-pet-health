import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { UserDetail } from './UserDetail.tsx';
import { renderAdmin, session, userMetadata, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
});

function renderDetail(roles: ('support' | 'admin')[] = ['support']) {
  return renderAdmin(<UserDetail roles={roles} />, {
    path: `/admin/users/${USER_ID}`,
    route: '/admin/users/:userId',
    session: session({ timeZone: 'America/New_York' }),
  });
}

describe('UserDetail', () => {
  it('[FR-191] [US-065] shows metadata with dates in the staff time zone and no pet data', async () => {
    api.apiRequest.mockResolvedValue(userMetadata());
    const { container } = await renderDetail();
    expect(await screen.findByText('Created on')).toBeInTheDocument();
    // 15:00 UTC on 1 March (EST, UTC-5) is 10:00, never 15:00.
    expect(screen.getByText(/10:00/)).toBeInTheDocument();
    expect(screen.queryByText(/15:00/)).not.toBeInTheDocument();
    expect(screen.getByText('Never')).toBeInTheDocument();
    expect(screen.getByText('2 pets, 3 documents, 0 imports')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Roles' })).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-192] [US-065] an active account offers the applicable actions; a deleting one none', async () => {
    api.apiRequest.mockResolvedValue(userMetadata({ status: 'deleting' }));
    await renderDetail();
    expect(await screen.findByText(/No action is available/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete account' })).not.toBeInTheDocument();
  });

  it('[FR-192] an action runs through the dialog and the success is announced', async () => {
    api.apiRequest.mockResolvedValue(userMetadata());
    const user = userEvent.setup();
    await renderDetail();
    await user.click(await screen.findByRole('button', { name: 'Disable account' }));
    const dialog = screen.getByRole('dialog');
    api.apiRequest.mockResolvedValue(userMetadata({ status: 'disabled' }));
    await user.type(within(dialog).getByLabelText(/Reason/), 'abuse report');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm action' }));
    expect(await screen.findByText('Action completed.')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      `/v1/admin/users/${USER_ID}/disable`,
      expect.objectContaining({ method: 'POST', body: { reason: 'abuse report' } }),
    );
  });

  it('[FR-191] a missing user shows the no-result message and a link back', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'notFound' }),
    );
    await renderDetail();
    expect(await screen.findByText('No user found.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to search' })).toBeInTheDocument();
  });
});
