import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { MfaSetup } from './MfaSetup.tsx';
import { renderEn } from './test-utils.tsx';

const amplify = vi.hoisted(() => ({
  setUpTOTP: vi.fn(),
  verifyTOTPSetup: vi.fn(),
  updateMFAPreference: vi.fn(),
  fetchUserAttributes: vi.fn(),
}));
vi.mock('aws-amplify/auth', () => amplify);
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const getSetupUri = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  getSetupUri.mockReturnValue(new URL('otpauth://totp/Truffe%20dev:a%40b.fr?secret=JBSWY3DP&issuer=Truffe%20dev'));
  amplify.setUpTOTP.mockResolvedValue({ sharedSecret: 'JBSWY3DP', getSetupUri });
  amplify.fetchUserAttributes.mockResolvedValue({ email: 'a@b.fr' });
  amplify.verifyTOTPSetup.mockResolvedValue(undefined);
  amplify.updateMFAPreference.mockResolvedValue(undefined);
  api.apiRequest.mockResolvedValue({ mfaEnabled: true, changed: true });
});

describe('MfaSetup', () => {
  it('[US-006] [FR-013] [NFR-021] shows a local QR data image and the secret with the issuer and email', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup env="dev" />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));

    const img = await screen.findByRole('img', { name: /QR code/ });
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(getSetupUri).toHaveBeenCalledWith('Truffe dev', 'a@b.fr');
    expect(screen.getByText('JBSWY3DP')).toBeInTheDocument();
  });

  it('[US-006] [FR-013] [FR-015] verifies, prefers TOTP, then syncs the server state', async () => {
    const user = userEvent.setup();
    const onEnabled = vi.fn();
    await renderEn(<MfaSetup onEnabled={onEnabled} />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await user.type(await screen.findByLabelText('Authenticator app code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));

    expect(await screen.findByText(/Two-factor authentication enabled/)).toBeInTheDocument();
    expect(amplify.verifyTOTPSetup).toHaveBeenCalledWith({ code: '123456' });
    expect(amplify.updateMFAPreference).toHaveBeenCalledWith({ totp: 'PREFERRED' });
    expect(api.apiRequest).toHaveBeenCalledWith('/v1/me/mfa/sync', expect.objectContaining({ method: 'POST' }));
    expect(onEnabled).toHaveBeenCalled();
  });

  it('[US-006] [FR-013] a wrong code shows the invalid-code message and does not sync', async () => {
    amplify.verifyTOTPSetup.mockRejectedValue(Object.assign(new Error('x'), { name: 'EnableSoftwareTokenMFAException' }));
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await user.type(await screen.findByLabelText('Authenticator app code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));

    expect(await screen.findByText('Incorrect code. Try again with the current code.')).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[US-006] [FR-013] rejects a malformed code before calling Cognito', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await user.type(await screen.findByLabelText('Authenticator app code'), '12');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));

    expect(screen.getByText('Enter the 6-digit code.')).toBeInTheDocument();
    expect(amplify.verifyTOTPSetup).not.toHaveBeenCalled();
  });

  it('[US-006] [FR-013] copy button writes the secret to the clipboard and announces it', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await screen.findByRole('img', { name: /QR code/ });
    const spy = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Copy the key' }));

    expect(spy).toHaveBeenCalledWith('JBSWY3DP');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Key copied.'));
  });

  it('[NFR-022] [US-006] setup step has no axe violations', async () => {
    const user = userEvent.setup();
    const { container } = await renderEn(<MfaSetup />);
    await user.click(screen.getByRole('button', { name: 'Enable' }));
    await screen.findByRole('img', { name: /QR code/ });
    expect(await axe(container)).toHaveNoViolations();
  });
});
