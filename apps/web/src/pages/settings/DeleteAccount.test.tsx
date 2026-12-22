import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { DeleteAccount } from './DeleteAccount.tsx';
import { renderEn } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
const auth = vi.hoisted(() => ({ useAuth: vi.fn(), signOut: vi.fn() }));
vi.mock('../../auth/AuthProvider.tsx', () => ({ useAuth: auth.useAuth }));

beforeEach(() => {
  api.apiRequest.mockReset();
  auth.signOut.mockReset().mockResolvedValue(undefined);
  auth.useAuth.mockReturnValue({ account: { mfaEnabled: false }, signOut: auth.signOut });
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  // jsdom has no <dialog> modal support.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
  };
});

const ui = (
  <MemoryRouter initialEntries={['/app/settings/privacy']}>
    <Routes>
      <Route path="/app/settings/privacy" element={<DeleteAccount />} />
      <Route path="/account-deleted" element={<p>deleted page</p>} />
    </Routes>
  </MemoryRouter>
);

async function open(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Delete my account' }));
}

describe('DeleteAccount', () => {
  it('[US-011] [FR-023] opens a labelled dialog without axe violations', async () => {
    const user = userEvent.setup();
    const { container } = await renderEn(ui);
    await open(user);
    expect(screen.getByRole('dialog', { name: 'Delete my account permanently?' })).toBeTruthy();
    expect(screen.queryByLabelText('Authenticator app code')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-011] [FR-023] requires the checkbox, then deletes, signs out and navigates', async () => {
    api.apiRequest.mockResolvedValue({
      status: 'deletion_requested',
      requestedAt: '2026-12-22T10:00:00Z',
    });
    const user = userEvent.setup();
    await renderEn(ui);
    await open(user);
    await user.type(screen.getByLabelText('Password'), 'Truffe2026abc');
    await user.click(screen.getByRole('button', { name: 'Delete my account permanently' }));
    expect(
      await screen.findAllByText('Check the box to confirm that you understand.'),
    ).toBeTruthy();
    expect(api.apiRequest).not.toHaveBeenCalled();
    await user.click(screen.getByLabelText('I understand this is permanent'));
    await user.click(screen.getByRole('button', { name: 'Delete my account permanently' }));
    await waitFor(() => expect(auth.signOut).toHaveBeenCalled());
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/deletion',
      expect.objectContaining({ body: { password: 'Truffe2026abc', confirm: true } }),
    );
    expect(await screen.findByText('deleted page')).toBeTruthy();
  });

  it('[US-011] [FR-023] shows the code field when the API answers mfa_code_required', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 400,
        code: 'INVALID_CREDENTIALS',
        messageKey: 'errors:INVALID_CREDENTIALS',
        details: { reason: 'mfa_code_required' },
      }),
    );
    const user = userEvent.setup();
    await renderEn(ui);
    await open(user);
    await user.type(screen.getByLabelText('Password'), 'Truffe2026abc');
    await user.click(screen.getByLabelText('I understand this is permanent'));
    await user.click(screen.getByRole('button', { name: 'Delete my account permanently' }));
    expect(await screen.findByLabelText('Authenticator app code')).toBeTruthy();
    expect(screen.getAllByText('Enter the 6-digit code from your authenticator app.')).toBeTruthy();
  });

  it('[US-011] [FR-023] asks for the TOTP code when MFA is on and sends it', async () => {
    auth.useAuth.mockReturnValue({ account: { mfaEnabled: true }, signOut: auth.signOut });
    api.apiRequest.mockResolvedValue({
      status: 'deletion_requested',
      requestedAt: '2026-12-22T10:00:00Z',
    });
    const user = userEvent.setup();
    await renderEn(ui);
    await open(user);
    await user.type(screen.getByLabelText('Password'), 'Truffe2026abc');
    await user.type(screen.getByLabelText('Authenticator app code'), '123456');
    await user.click(screen.getByLabelText('I understand this is permanent'));
    await user.click(screen.getByRole('button', { name: 'Delete my account permanently' }));
    await waitFor(() =>
      expect(api.apiRequest).toHaveBeenCalledWith(
        '/v1/me/deletion',
        expect.objectContaining({
          body: { password: 'Truffe2026abc', mfaCode: '123456', confirm: true },
        }),
      ),
    );
  });

  it('[US-011] [FR-023] shows a wrong-credentials error and stays signed in', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 400,
        code: 'INVALID_CREDENTIALS',
        messageKey: 'invalidCredentials',
      }),
    );
    const user = userEvent.setup();
    await renderEn(ui);
    await open(user);
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByLabelText('I understand this is permanent'));
    await user.click(screen.getByRole('button', { name: 'Delete my account permanently' }));
    expect(await screen.findByText('Password or code incorrect.')).toBeTruthy();
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});
