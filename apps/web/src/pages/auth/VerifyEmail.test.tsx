// [US-002] [FR-004] [FR-039] [NFR-022] verify e-mail page.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type * as client from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { AuthFlowError } from '../../auth/errors.ts';
import { createI18n } from '../../i18n/index.ts';
import { VerifyEmail } from './VerifyEmail.tsx';

const apiRequest = vi.hoisted(() => vi.fn());
const confirmSignUpCode = vi.hoisted(() => vi.fn());
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  apiRequest,
}));
vi.mock('../../auth/session.ts', () => ({ confirmSignUpCode }));

function Where() {
  const loc = useLocation();
  return <p data-testid="where">{`${loc.pathname}${loc.search}`}</p>;
}

async function renderPage(
  entry:
    | string
    | {
        pathname: string;
        search: string;
        state?: unknown;
      } = '/verify-email?email=claire%40example.com',
  lng: 'en' | 'fr' = 'en',
) {
  const i18n = await createI18n(lng);
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/sign-in" element={<Where />} />
          <Route path="/sign-up" element={<p>sign-up page</p>} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
}

async function enterCode(user: ReturnType<typeof userEvent.setup>, code: string) {
  await user.type(screen.getByLabelText(/Verification code/), code);
}

describe('VerifyEmail', () => {
  beforeEach(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    confirmSignUpCode.mockResolvedValue(undefined);
    apiRequest.mockResolvedValue({ status: 'code_sent_if_pending' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    apiRequest.mockReset();
    confirmSignUpCode.mockReset();
  });

  it('[US-002] [FR-004] shows the e-mail and, after sign-up, the neutral message', async () => {
    await renderPage({
      pathname: '/verify-email',
      search: '?email=claire%40example.com',
      state: { fromSignUp: true },
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByText(/claire@example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/If this address can be used/)).toBeInTheDocument();
  });

  it('[US-002] [FR-004] correct code confirms the sign-up and goes to sign-in?verified=1', async () => {
    const user = userEvent.setup();
    await renderPage();
    await enterCode(user, '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/sign-in?verified=1'),
    );
    expect(confirmSignUpCode).toHaveBeenCalledWith('claire@example.com', '123456');
  });

  it('[US-002] [FR-004] the code field accepts digits only', async () => {
    const user = userEvent.setup();
    await renderPage();
    await enterCode(user, '12ab34');
    expect(screen.getByLabelText(/Verification code/)).toHaveValue('1234');
  });

  it('[US-002] [FR-004] incomplete code: field error, no call', async () => {
    const user = userEvent.setup();
    await renderPage();
    await enterCode(user, '123');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(confirmSignUpCode).not.toHaveBeenCalled();
    expect(screen.getByText('Enter the 6-digit code.')).toBeInTheDocument();
  });

  it('[US-002] [FR-004] wrong code shows the mismatch message on the field', async () => {
    confirmSignUpCode.mockRejectedValueOnce(
      new AuthFlowError({
        code: 'CODE_MISMATCH',
        messageKey: 'codeMismatch',
        needsVerification: false,
      }),
    );
    const user = userEvent.setup();
    await renderPage();
    await enterCode(user, '000000');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(
      await screen.findByText('Incorrect code. Check the code and try again.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Verification code/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('[US-002] [FR-004] expired code: message, resend available, sign up again hint', async () => {
    confirmSignUpCode.mockRejectedValueOnce(
      new AuthFlowError({
        code: 'CODE_EXPIRED',
        messageKey: 'codeExpired',
        needsVerification: false,
      }),
    );
    const user = userEvent.setup();
    await renderPage();
    await enterCode(user, '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(
      await screen.findByText('This code has expired. Request a new one.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend code' })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Create my account again' })).toHaveAttribute(
      'href',
      '/sign-up',
    );
  });

  it('[US-002] [FR-004] resend posts the e-mail and shows the neutral confirmation', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByRole('button', { name: 'Resend code' }));
    expect(
      await screen.findByText('If a code can be sent, it will arrive in a few moments.'),
    ).toBeInTheDocument();
    const [path, options] = apiRequest.mock.calls[0] as [
      string,
      { method: string; body: unknown; anonymous: boolean },
    ];
    expect(path).toBe('/v1/auth/resend-code');
    expect(options).toMatchObject({
      method: 'POST',
      anonymous: true,
      body: { email: 'claire@example.com', locale: 'en' },
    });
  });

  it('[US-002] [FR-004] resend limit (429): told to try again later', async () => {
    apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 429, code: 'RATE_LIMITED', messageKey: 'rateLimited' }),
    );
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByRole('button', { name: 'Resend code' }));
    expect(
      await screen.findByText('Too many codes requested. Try again later.'),
    ).toBeInTheDocument();
  });

  it('[US-002] [FR-004] resend 503 shows the delivery message', async () => {
    apiRequest.mockRejectedValueOnce(
      new ApiClientError({
        status: 503,
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        messageKey: 'emailDeliveryUnavailable',
      }),
    );
    const user = userEvent.setup();
    await renderPage();
    await user.click(screen.getByRole('button', { name: 'Resend code' }));
    expect(
      await screen.findByText('We cannot send the email right now, try again later.'),
    ).toBeInTheDocument();
  });

  it('[US-002] [FR-004] without e-mail in the URL, resend is disabled and a generic intro is shown', async () => {
    await renderPage('/verify-email');
    expect(screen.getByRole('button', { name: 'Resend code' })).toBeDisabled();
    expect(screen.getByText(/Enter the 6-digit code you received by email/)).toBeInTheDocument();
  });

  it('[FR-039] [US-017] offline: no call, message shown, code kept', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const user = userEvent.setup();
    await renderPage();
    await enterCode(user, '123456');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(confirmSignUpCode).not.toHaveBeenCalled();
    expect(
      await screen.findByText('You are offline, try again when connected'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Verification code/)).toHaveValue('123456');
  });

  it('[NFR-022] has no axe violations (idle and with an error)', async () => {
    confirmSignUpCode.mockRejectedValueOnce(
      new AuthFlowError({
        code: 'CODE_MISMATCH',
        messageKey: 'codeMismatch',
        needsVerification: false,
      }),
    );
    const user = userEvent.setup();
    const { container } = await renderPage();
    expect(await axe(container)).toHaveNoViolations();
    await enterCode(user, '000000');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    await screen.findByText('Incorrect code. Check the code and try again.');
    expect(await axe(container)).toHaveNoViolations();
  });
});
