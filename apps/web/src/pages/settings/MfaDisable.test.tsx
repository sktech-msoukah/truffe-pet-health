import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { MfaDisable } from './MfaDisable.tsx';
import { renderEn } from './test-utils.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const qc = vi.hoisted(() => ({ invalidateQueries: vi.fn() }));
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useQueryClient: () => qc,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
  qc.invalidateQueries.mockReset();
});

async function openForm(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'Disable' }));
  await user.type(screen.getByLabelText('Password'), 'Truffe2026abc');
  await user.type(screen.getByLabelText('Authenticator app code'), '123456');
}

describe('MfaDisable', () => {
  it('[US-006] [FR-015] sends password and code to /v1/me/mfa/disable and confirms', async () => {
    api.apiRequest.mockResolvedValue({ mfaEnabled: false, changed: true });
    const onDisabled = vi.fn();
    const user = userEvent.setup();
    await renderEn(<MfaDisable onDisabled={onDisabled} />);
    await openForm(user);
    await user.click(screen.getByRole('button', { name: 'Disable authentication' }));

    await waitFor(() => expect(onDisabled).toHaveBeenCalled()); // the parent shows the message (m7)
    expect(api.apiRequest).toHaveBeenCalledWith(
      '/v1/me/mfa/disable',
      expect.objectContaining({
        method: 'POST',
        body: { password: 'Truffe2026abc', code: '123456' },
      }),
    );
    expect(onDisabled).toHaveBeenCalled();
  });

  it('[US-006] [FR-015] wrong password or code shows one neutral error and keeps the form', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({
        status: 400,
        code: 'INVALID_CREDENTIALS',
        messageKey: 'invalidCredentials',
      }),
    );
    const user = userEvent.setup();
    await renderEn(<MfaDisable />);
    await openForm(user);
    await user.click(screen.getByRole('button', { name: 'Disable authentication' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password incorrect.');
    expect(screen.getByRole('button', { name: 'Disable authentication' })).toBeInTheDocument();
  });

  it('[US-006] [FR-015] [n3] 409 MFA_NOT_ENABLED shows the message and refreshes the session', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 409, code: 'MFA_NOT_ENABLED', messageKey: 'mfaNotEnabled' }),
    );
    const user = userEvent.setup();
    await renderEn(<MfaDisable />);
    await openForm(user);
    await user.click(screen.getByRole('button', { name: 'Disable authentication' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Two-factor authentication is not enabled on this account.',
    );
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me', 'session'] });
  });

  it('[US-006] [FR-015] requires both fields client-side', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaDisable />);
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    await user.click(screen.getByRole('button', { name: 'Disable authentication' }));

    expect(screen.getByText('This field is required.')).toBeInTheDocument();
    expect(screen.getByText('Enter the 6-digit code.')).toBeInTheDocument();
    expect(api.apiRequest).not.toHaveBeenCalled();
  });

  it('[US-006] [FR-015] opening the form focuses the heading; Cancel clears the fields (m8)', async () => {
    const user = userEvent.setup();
    await renderEn(<MfaDisable />);
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    expect(screen.getByRole('heading', { level: 3 })).toHaveFocus();
    await user.type(screen.getByLabelText('Password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Authenticator app code')).toHaveValue('');
  });

  it('[NFR-022] [US-006] open form has no axe violations', async () => {
    const user = userEvent.setup();
    const { container } = await renderEn(<MfaDisable />);
    await user.click(screen.getByRole('button', { name: 'Disable' }));
    expect(await axe(container)).toHaveNoViolations();
  });
});
