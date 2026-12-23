import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../../api/client.ts';
import { ChangeEmail } from './ChangeEmail.tsx';
import { PREFS, SESSION } from './settings-account-fixtures.ts';
import { renderEn } from './test-utils.tsx';

interface Init {
  method?: string;
  body?: Record<string, unknown> & { displayName?: string };
  headers?: Record<string, string>;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
const auth = vi.hoisted(() => ({ getAccessToken: vi.fn() }));
vi.mock('../../auth/session-core.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAccessToken: auth.getAccessToken,
}));

const EXPIRES = '2026-12-23T10:00:00Z';
let prefs: object = PREFS;
let session: object = SESSION;
let verifyError: Error | null = null;

beforeEach(() => {
  prefs = PREFS;
  session = SESSION;
  verifyError = null;
  auth.getAccessToken.mockReset().mockResolvedValue('token');
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string) => {
    if (path === '/v1/me/session') return Promise.resolve(session);
    if (path === '/v1/me/email-change')
      return Promise.resolve({ status: 'code_sent_if_possible', expiresAt: EXPIRES });
    if (path === '/v1/me/email-change/verify')
      return verifyError
        ? Promise.reject(verifyError)
        : Promise.resolve({ status: 'email_changed' });
    return Promise.resolve(prefs);
  });
});

const body = (path: string): Record<string, unknown> | undefined =>
  api.apiRequest.mock.calls.find(([p]) => p === path)?.[1]?.body;

describe('ChangeEmail', () => {
  it('[US-009] [FR-018] step 1 sends the request and shows the neutral confirmation', async () => {
    const user = userEvent.setup();
    const { container } = await renderEn(<ChangeEmail />);
    await user.type(await screen.findByLabelText('New email address'), 'new@example.com');
    await user.type(screen.getByLabelText('Your password'), 'Secret-pass-123');
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText(/If this address can receive email/)).toBeInTheDocument();
    expect(body('/v1/me/email-change')).toEqual({
      newEmail: 'new@example.com',
      password: 'Secret-pass-123',
    });
    expect(await screen.findByLabelText('Code received by email')).toBeInTheDocument();
  }, 20000);

  it('[US-009] [FR-018] rejects an invalid address before sending', async () => {
    const user = userEvent.setup();
    await renderEn(<ChangeEmail />);
    await user.type(await screen.findByLabelText('New email address'), 'nope');
    await user.type(screen.getByLabelText('Your password'), 'x');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect((await screen.findAllByText(/valid email address/)).length).toBeGreaterThan(0);
    expect(body('/v1/me/email-change')).toBeUndefined();
  });

  it('[US-009] [FR-018] asks for the authenticator code when MFA is on', async () => {
    session = { ...SESSION, mfaEnabled: true };
    const user = userEvent.setup();
    await renderEn(<ChangeEmail />);
    await user.type(await screen.findByLabelText('New email address'), 'new@example.com');
    await user.type(screen.getByLabelText('Your password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect((await screen.findAllByText(/6-digit code/)).length).toBeGreaterThan(0);
    await user.type(screen.getByLabelText('Authenticator code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(body('/v1/me/email-change')?.mfaCode).toBe('123456'));
  });

  it('[US-009] [FR-018] a pending change shows the masked address and expiry; confirming refreshes the session', async () => {
    prefs = {
      ...PREFS,
      pendingEmailChange: { newEmailMasked: 'n***@example.com', expiresAt: EXPIRES },
    };
    const user = userEvent.setup();
    const { container } = await renderEn(<ChangeEmail />);
    expect(await screen.findByText(/n\*\*\*@example\.com/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Code received by email'), '123456');
    await user.type(screen.getByLabelText('Your password'), 'Secret-pass-123');
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Your email address has been changed.')).toBeInTheDocument();
    expect(auth.getAccessToken).toHaveBeenCalledWith(true);
    expect(body('/v1/me/email-change/verify')).toEqual({
      code: '123456',
      password: 'Secret-pass-123',
    });
  });

  it('[US-009] [FR-018] a wrong code is reported on the code field', async () => {
    prefs = {
      ...PREFS,
      pendingEmailChange: { newEmailMasked: 'n***@example.com', expiresAt: EXPIRES },
    };
    verifyError = new ApiClientError({
      status: 400,
      code: 'INVALID_VERIFICATION_CODE',
      messageKey: 'invalidVerificationCode',
    });
    const user = userEvent.setup();
    await renderEn(<ChangeEmail />);
    await user.type(await screen.findByLabelText('Code received by email'), '123456');
    await user.type(screen.getByLabelText('Your password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect((await screen.findAllByText('Incorrect or expired code.')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Code received by email')).toHaveAttribute('aria-invalid', 'true');
  });
});
