import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { RolesEditor } from './RolesEditor.tsx';
import { renderAdmin, STAFF_ID, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('RolesEditor', () => {
  it('[FR-193] [US-066] grants a role with a reason and shows the effective-after-sign-in notice', async () => {
    api.apiRequest.mockResolvedValue({ roles: ['support'], effectiveAfterTokenRefresh: true });
    const user = userEvent.setup();
    const { container } = await renderAdmin(
      <RolesEditor user={{ userId: USER_ID, roles: [] }} selfId={STAFF_ID} />,
    );
    expect(screen.getByText(/next sign-in or within an hour/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('checkbox', { name: 'Support' }));
    await user.click(screen.getByRole('button', { name: 'Save roles' }));
    expect(await screen.findByText('Enter a reason before confirming.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Reason/), 'new hire');
    await user.click(screen.getByRole('button', { name: 'Save roles' }));
    expect(await screen.findByText('Roles saved.')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      `/v1/admin/users/${USER_ID}/roles`,
      expect.objectContaining({ method: 'PUT', body: { roles: ['support'], reason: 'new hire' } }),
    );
  });

  it("[FR-193] the editor is disabled for the caller's own account, with an explanation", async () => {
    await renderAdmin(
      <RolesEditor user={{ userId: STAFF_ID, roles: ['admin'] }} selfId={STAFF_ID} />,
    );
    expect(screen.getByText('You cannot change your own roles.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Administrator' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save roles' })).toBeDisabled();
  });
});
