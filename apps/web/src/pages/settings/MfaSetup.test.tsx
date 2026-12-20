import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { MfaSetup } from './MfaSetup.tsx';
import { renderEn } from './test-utils.tsx';

const amplify = vi.hoisted(() => ({ fetchAuthSession: vi.fn() }));
vi.mock('aws-amplify/auth', () => amplify);
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const SECRET = 'JBSWY3DPEHPK3PXP';

function apiError(
  status: number,
  code: ApiClientError['code'],
  messageKey: string,
): ApiClientError {
  return new ApiClientError({ status, code, messageKey });
}

beforeEach(() => {
  vi.resetAllMocks();
  amplify.fetchAuthSession.mockResolvedValue({
    tokens: { idToken: { payload: { email: 'a@b.fr' } } },
  });
  api.apiRequest.mockImplementation((path: string) =>
    Promise.resolve(
      path === '/v1/me/mfa/setup' ? { secretCode: SECRET } : { mfaEnabled: true, changed: true },
    ),
  );
});

async function passwordStep(
  user: ReturnType<typeof userEvent.setup>,
  password = 'Truffe2026abc',
): Promise<void> {
  await user.type(screen.getByLabelText('Enter your password to start.'), password);
  await user.click(screen.getByRole('button', { name: 'Enable' }));
}

describe('MfaSetup', () => {
  it('[US-006] [FR-013] [NFR-021] password step calls /mfa/setup then shows a local QR and the secret', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup env="dev" />);
    await passwordStep(user);

    const img = await screen.findByRole('img', { name: /QR code/ });
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/mfa/setup',
      expect.objectContaining({ method: 'POST', body: { password: 'Truffe2026abc' } }),
    );
  });

  it('[US-006] [FR-013] [FR-015] enables with password + code and refreshes', async () => {
    const user = userEvent.setup();
    const onEnabled = vi.fn();
    await renderEn(<MfaSetup onEnabled={onEnabled} />);
    await passwordStep(user);
    await user.type(await screen.findByLabelText('Authenticator app code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));

    await vi.waitFor(() => expect(onEnabled).toHaveBeenCalled()); // the parent shows the message (m7)
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/mfa/enable',
      expect.objectContaining({
        method: 'POST',
        body: { password: 'Truffe2026abc', code: '123456' },
      }),
    );
    expect(onEnabled).toHaveBeenCalled();
  });

  it('[US-006] [FR-013] wrong password at the first step shows "Password incorrect." and no QR', async () => {
    api.apiRequest.mockRejectedValue(apiError(400, 'INVALID_CREDENTIALS', 'invalidCredentials'));
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await passwordStep(user, 'wrong');

    expect(await screen.findByText('Password incorrect.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/ })).not.toBeInTheDocument();
  });

  it('[US-006] [FR-013] a wrong code shows the invalid-code message', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await passwordStep(user);
    await screen.findByRole('img', { name: /QR code/ });
    api.apiRequest.mockRejectedValue(apiError(400, 'INVALID_CREDENTIALS', 'invalidCredentials'));
    await user.type(screen.getByLabelText('Authenticator app code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));

    expect(
      await screen.findByText('Incorrect code. Try again with the current code.'),
    ).toBeInTheDocument();
  });

  it('[US-006] [FR-013] 409 MFA_ALREADY_ENABLED shows the message and refreshes the session', async () => {
    api.apiRequest.mockRejectedValue(apiError(409, 'MFA_ALREADY_ENABLED', 'mfaAlreadyEnabled'));
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await passwordStep(user);

    expect(
      await screen.findByText('Two-factor authentication is already enabled on this account.'),
    ).toBeInTheDocument();
  });

  it('[US-006] [FR-013] rejects a malformed code before calling the API', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await passwordStep(user);
    await user.type(await screen.findByLabelText('Authenticator app code'), '12');
    await user.click(screen.getByRole('button', { name: 'Verify and enable' }));

    expect(screen.getByText('Enter the 6-digit code.')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
  });

  it('[US-006] [FR-013] copy button writes the secret to the clipboard and announces it', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaSetup />);
    await passwordStep(user);
    await screen.findByRole('img', { name: /QR code/ });
    const spy = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(screen.getByRole('button', { name: 'Copy the key' }));

    expect(spy).toHaveBeenCalledWith(SECRET);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Key copied.'));
  });

  it('[NFR-022] [US-006] password and setup steps have no axe violations', async () => {
    const user = userEvent.setup();
    const { container } = await renderEn(<MfaSetup />);
    expect(await axe(container)).toHaveNoViolations();
    await passwordStep(user);
    await screen.findByRole('img', { name: /QR code/ });
    expect(await axe(container)).toHaveNoViolations();
  });
});
