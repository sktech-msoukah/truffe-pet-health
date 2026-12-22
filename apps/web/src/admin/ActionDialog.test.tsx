import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ActionDialog } from './ActionDialog.tsx';
import { renderAdmin, userMetadata, USER_ID } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
});

const noop = (): void => undefined;

describe('ActionDialog', () => {
  it('[FR-192] the reason is required: nothing is sent without it', async () => {
    const user = userEvent.setup();
    const { baseElement } = await renderAdmin(
      <ActionDialog action="quota-reset" userId={USER_ID} onClose={noop} onDone={noop} />,
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm action' }));
    expect(
      await within(dialog).findByText('Enter a reason before confirming.'),
    ).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalled();
    expect(await axe(baseElement)).toHaveNoViolations();
  });

  it('[FR-192] [US-065] the MFA reset needs the attestation checkbox, then sends it', async () => {
    api.apiRequest.mockResolvedValue(userMetadata());
    const onDone = vi.fn();
    const user = userEvent.setup();
    await renderAdmin(
      <ActionDialog action="mfa-reset" userId={USER_ID} onClose={noop} onDone={onDone} />,
    );
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Reason/), 'lost phone');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm action' }));
    expect(
      await within(dialog).findByText('Confirm this statement to continue.'),
    ).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalled();
    await user.click(within(dialog).getByLabelText(/controls the account email/));
    await user.click(within(dialog).getByRole('button', { name: 'Confirm action' }));
    expect(onDone).toHaveBeenCalledWith('mfa-reset');
    expect(api.apiRequest).toHaveBeenCalledWith(
      `/v1/admin/users/${USER_ID}/mfa-reset`,
      expect.objectContaining({ body: { reason: 'lost phone', emailControlVerified: true } }),
    );
  });

  it('[FR-195] the deletion carries its own attestation and a destructive confirmation', async () => {
    api.apiRequest.mockResolvedValue({ accepted: true });
    const user = userEvent.setup();
    await renderAdmin(
      <ActionDialog action="deletion" userId={USER_ID} onClose={noop} onDone={noop} />,
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('This action is difficult to reverse.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Confirm action' })).toHaveClass(
      'ui-button--danger',
    );
    await user.type(within(dialog).getByLabelText(/Reason/), 'user request');
    await user.click(within(dialog).getByLabelText(/comes from the account email/));
    await user.click(within(dialog).getByRole('button', { name: 'Confirm action' }));
    expect(api.apiRequest).toHaveBeenCalledWith(
      `/v1/admin/users/${USER_ID}/deletion`,
      expect.objectContaining({ body: { reason: 'user request', requestFromAccountEmail: true } }),
    );
  });
});
