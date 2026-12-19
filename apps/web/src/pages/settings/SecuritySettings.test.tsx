import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { SecuritySettings } from './SecuritySettings.tsx';
import { renderEn } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
const auth = vi.hoisted(() => ({ signOut: vi.fn(), signOutLocal: vi.fn() }));
vi.mock('../../auth/AuthProvider.tsx', () => ({ useAuth: () => ({ signOut: auth.signOut, status: 'signedIn' }) }));
vi.mock('../../auth/session.ts', () => ({ signOutLocal: auth.signOutLocal }));
vi.mock('aws-amplify/auth', () => ({
  setUpTOTP: vi.fn(),
  verifyTOTPSetup: vi.fn(),
  updateMFAPreference: vi.fn(),
  fetchUserAttributes: vi.fn(),
}));
const install = vi.hoisted(() => ({ mode: 'prompt', promptInstall: vi.fn() }));
vi.mock('../../pwa/install.ts', () => ({
  useInstallMode: () => install.mode,
  promptInstall: install.promptInstall,
}));

const SESSION = {
  sub: '3f1c2a54-8f8e-4a69-9d5b-0c6a4b1d2e3f',
  status: 'active',
  language: 'en',
  timeZone: 'Europe/Paris',
  mfaEnabled: false,
  createdAt: '2026-01-01T10:00:00Z',
};

function route(session: object = SESSION): void {
  api.apiRequest.mockImplementation((path: string) => {
    if (path === '/v1/me/session') return Promise.resolve(session);
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  api.apiRequest.mockReset();
  auth.signOut.mockReset().mockResolvedValue(undefined);
  auth.signOutLocal.mockReset().mockResolvedValue(undefined);
  install.mode = 'prompt';
  install.promptInstall.mockReset().mockResolvedValue('accepted');
  route();
});

const NEW_PW = 'Truffe2027xyzw';

async function fillPassword(user: ReturnType<typeof userEvent.setup>, confirm = NEW_PW): Promise<void> {
  await user.type(screen.getByLabelText('Current password'), 'Truffe2026abc');
  await user.type(screen.getByLabelText('New password'), NEW_PW);
  await user.type(screen.getByLabelText('Confirm new password'), confirm);
  await user.click(screen.getByRole('button', { name: 'Change password' }));
}

describe('SecuritySettings', () => {
  it('[US-005] [FR-012] changes the password through POST /v1/me/password and confirms', async () => {
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    await fillPassword(user);

    expect(await screen.findByText(/Password changed/)).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/password',
      expect.objectContaining({
        method: 'POST',
        body: { currentPassword: 'Truffe2026abc', newPassword: NEW_PW },
      }),
    );
  });

  it('[US-005] [FR-012] [FR-002] rejects a weak or mismatched new password client-side', async () => {
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    await fillPassword(user, 'different');

    expect(await screen.findAllByText('The passwords do not match.')).not.toHaveLength(0);
    expect(api.apiRequest).not.toHaveBeenCalledWith('/v1/me/password', expect.anything());
  });

  it('[US-005] [FR-012] a wrong current password is reported on its field', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      path === '/v1/me/session'
        ? Promise.resolve(SESSION)
        : Promise.reject(new ApiClientError({ status: 400, code: 'INVALID_CREDENTIALS', messageKey: 'invalidCredentials' })),
    );
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    await fillPassword(user);

    expect(await screen.findAllByText('The current password is incorrect.')).not.toHaveLength(0);
    expect(screen.getByLabelText('Current password')).toHaveAttribute('aria-invalid', 'true');
  });

  it('[US-006] [FR-015] shows the lost-authenticator text with the support contact', async () => {
    await renderEn(<SecuritySettings />);
    expect(await screen.findByText(/Lost your authenticator\?.*support@truffe\.example/)).toBeInTheDocument();
  });

  it('[US-006] [FR-013] shows Enable when MFA is off and Disable when it is on', async () => {
    const view = await renderEn(<SecuritySettings />);
    expect(await screen.findByRole('button', { name: 'Enable' })).toBeInTheDocument();
    view.unmount();

    route({ ...SESSION, mfaEnabled: true });
    await renderEn(<SecuritySettings />);
    expect(await screen.findByRole('button', { name: 'Disable' })).toBeInTheDocument();
    expect(screen.getByText('Enabled')).toBeInTheDocument();
  });

  it('[US-005] [FR-010] sign out of all devices asks for confirmation, calls the API, then signs out locally', async () => {
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));

    const dialog = screen.getByRole('dialog', { name: 'Sign out of all devices?' });
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(api.apiRequest).not.toHaveBeenCalledWith('/v1/me/sign-out-all', expect.anything());

    await user.click(within(dialog).getByRole('button', { name: 'Sign out everywhere' }));
    await waitFor(() => expect(auth.signOutLocal).toHaveBeenCalled());
    expect(api.apiRequest).toHaveBeenCalledWith('/v1/me/sign-out-all', expect.objectContaining({ method: 'POST' }));
  });

  it('[US-005] [FR-010] cancelling or Escape closes the dialog, returns focus and calls nothing', async () => {
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    const opener = screen.getByRole('button', { name: 'Sign out of all devices' });
    await user.click(opener);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(api.apiRequest).not.toHaveBeenCalledWith('/v1/me/sign-out-all', expect.anything());
  });

  it('[US-005] [FR-010] keeps the session and shows an error when sign-out-all fails', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      path === '/v1/me/session'
        ? Promise.resolve(SESSION)
        : Promise.reject(new ApiClientError({ status: 500, code: 'INTERNAL_ERROR', messageKey: 'internal' })),
    );
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));
    await user.click(screen.getByRole('button', { name: 'Sign out everywhere' }));

    expect(await screen.findByText('Signing out of all devices failed. Try again.')).toBeInTheDocument();
    expect(auth.signOutLocal).not.toHaveBeenCalled();
  });

  it('[US-005] [FR-010] signs out this device', async () => {
    const user = userEvent.setup();
    await renderEn(<SecuritySettings />);
    await user.click(screen.getByRole('button', { name: 'Sign out of this device' }));
    expect(auth.signOut).toHaveBeenCalled();
  });

  it('[US-016] [FR-038] [CL-15] install entry: native prompt, iOS steps, installed, unavailable', async () => {
    const user = userEvent.setup();
    const view = await renderEn(<SecuritySettings />);
    await user.click(await screen.findByRole('button', { name: 'Install' }));
    expect(install.promptInstall).toHaveBeenCalled();
    view.unmount();

    for (const [mode, text] of [
      ['ios', 'Tap Share, then Add to Home Screen.'],
      ['installed', 'The app is already installed.'],
      ['unavailable', 'Installation is not available in this browser.'],
    ] as const) {
      install.mode = mode;
      const again = await renderEn(<SecuritySettings />);
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Install' })).not.toBeInTheDocument();
      again.unmount();
    }
  });

  it('[US-006] [NFR-022] shows an error with retry when the session cannot be loaded', async () => {
    api.apiRequest.mockRejectedValue(new ApiClientError({ status: 500, code: 'INTERNAL_ERROR', messageKey: 'internal' }));
    await renderEn(<SecuritySettings />);
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('[NFR-022] [US-005] [US-006] [US-016] page and confirmation dialog have no axe violations', async () => {
    const user = userEvent.setup();
    const { container } = await renderEn(<SecuritySettings />);
    await screen.findByRole('button', { name: 'Enable' });
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Sign out of all devices' }));
    expect(await axe(container)).toHaveNoViolations();
  });
});
