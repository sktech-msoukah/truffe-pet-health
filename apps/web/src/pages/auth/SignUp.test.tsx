// [US-001] [FR-001] [FR-002] [FR-003] [FR-005] [FR-006] [FR-039] [NFR-022] sign-up page.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type * as client from '../../api/client.ts';
import { ApiClientError } from '../../api/client.ts';
import { createI18n } from '../../i18n/index.ts';
import { hasDirtyExcludedFields } from '../../forms/dirty-registry.ts';
import { SignUp } from './SignUp.tsx';

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  apiRequest,
}));

function Where() {
  const loc = useLocation();
  const email = (loc.state as { email?: string } | null)?.email ?? '';
  return <p data-testid="where" data-email={email}>{`${loc.pathname}${loc.search}`}</p>;
}

async function renderPage(lng: 'en' | 'fr' = 'en') {
  const i18n = await createI18n(lng);
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/sign-up']}>
        <Routes>
          <Route path="/sign-up" element={<SignUp />} />
          <Route path="/verify-email" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </I18nextProvider>,
  );
}

const PASSWORD = 'Truffe2026abc';

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  opts: { password?: string; boxes?: boolean } = {},
) {
  await user.type(screen.getByLabelText(/Email address/), 'Claire@Example.com ');
  await user.type(screen.getByLabelText(/^Password/), opts.password ?? PASSWORD);
  if (opts.boxes !== false) {
    await user.click(screen.getByRole('checkbox', { name: /Terms of Use/ }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/ }));
    await user.click(screen.getByRole('checkbox', { name: /15 or older/ }));
  }
}

describe('SignUp', () => {
  beforeEach(() => {
    apiRequest.mockResolvedValue({ status: 'verification_pending' });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    window.sessionStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    apiRequest.mockReset();
  });

  it('[US-001] [FR-001] [FR-003] [FR-006] submits the shared body with the UI language and goes to verify-email', async () => {
    const user = userEvent.setup();
    await renderPage('fr');
    await user.type(screen.getByLabelText(/Adresse e-mail/), 'claire@example.com');
    await user.type(screen.getByLabelText(/^Mot de passe/), PASSWORD);
    for (const box of screen.getAllByRole('checkbox')) await user.click(box);
    await user.click(screen.getByRole('button', { name: /Créer mon compte/ }));
    await waitFor(() => expect(screen.getByTestId('where')).toBeInTheDocument());
    expect(apiRequest).toHaveBeenCalledTimes(1);
    const [path, options] = apiRequest.mock.calls[0] as [
      string,
      { method: string; body: Record<string, unknown>; anonymous: boolean },
    ];
    expect(path).toBe('/v1/auth/sign-up');
    expect(options.method).toBe('POST');
    expect(options.anonymous).toBe(true);
    expect(options.body).toMatchObject({
      email: 'claire@example.com',
      password: PASSWORD,
      acceptTerms: true,
      acceptPrivacy: true,
      ageConfirmed: true,
      locale: 'fr',
    });
    expect(typeof options.body.timeZone).toBe('string');
    // The email travels in navigation state, never in the URL [m11].
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/verify-email$/);
    expect(screen.getByTestId('where')).toHaveAttribute('data-email', 'claire@example.com');
  });

  it('[US-001] [FR-006] sends locale en for the English UI', async () => {
    const user = userEvent.setup();
    await renderPage('en');
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    await waitFor(() => expect(apiRequest).toHaveBeenCalled());
    expect((apiRequest.mock.calls[0]![1] as { body: { locale: string } }).body.locale).toBe('en');
  });

  it('[US-001] [FR-002] weak password: no request, rule explained, summary focused', async () => {
    const user = userEvent.setup();
    await renderPage();
    await fill(user, { password: 'short1' });
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(apiRequest).not.toHaveBeenCalled();
    expect(
      screen.getAllByText('The password needs at least 12 characters, one letter and one digit.')
        .length,
    ).toBeGreaterThan(0);
    expect(screen.getByLabelText(/^Password/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveFocus();
  });

  it('[US-001] [FR-002] live checklist reflects the password rules', async () => {
    const user = userEvent.setup();
    await renderPage();
    const items = () => screen.getAllByRole('listitem').map((li) => li.getAttribute('data-met'));
    expect(items()).toEqual(['false', 'false', 'false']);
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    expect(items()).toEqual(['true', 'true', 'true']);
  });

  it('[US-001] [FR-002] [NFR-022] each rule has a translated screen-reader status (met / not met)', async () => {
    const user = userEvent.setup();
    await renderPage('en');
    const srStatus = () =>
      screen
        .getAllByRole('listitem')
        .map((li) => li.querySelector('.visually-hidden')?.textContent);
    expect(srStatus()).toEqual(['not met', 'not met', 'not met']);
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    expect(srStatus()).toEqual(['met', 'met', 'met']);
  });

  it('[US-001] [FR-002] [NFR-022] screen-reader status is translated in French', async () => {
    await renderPage('fr');
    const statuses = screen
      .getAllByRole('listitem')
      .map((li) => li.querySelector('.visually-hidden')?.textContent);
    expect(statuses).toEqual(['non respectée', 'non respectée', 'non respectée']);
  });

  it('[US-001] [FR-003] terms not ticked: flagged as required, no request', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByLabelText(/Email address/), 'claire@example.com');
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/ }));
    await user.click(screen.getByRole('checkbox', { name: /15 or older/ }));
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: /Terms of Use/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('checkbox', { name: /Privacy Policy/ })).not.toHaveAttribute(
      'aria-invalid',
    );
  });

  it('[US-001] [FR-003] age declaration missing: flagged as required, no request', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByLabelText(/Email address/), 'claire@example.com');
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await user.click(screen.getByRole('checkbox', { name: /Terms of Use/ }));
    await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/ }));
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: /15 or older/ })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(
      screen.getAllByText('You must be 15 or older to create an account.').length,
    ).toBeGreaterThan(0);
  });

  it('[US-001] [FR-003] terms and privacy labels link to the legal pages', async () => {
    await renderPage();
    expect(screen.getByRole('link', { name: 'Terms of Use' })).toHaveAttribute(
      'href',
      '/legal/terms',
    );
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute(
      'href',
      '/legal/privacy',
    );
  });

  it('[US-001] [FR-001] invalid email is rejected on the client', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.type(screen.getByLabelText(/Email address/), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Email address/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('[US-001] [FR-005] the same neutral flow applies whatever the server knows (always verify-email)', async () => {
    const user = userEvent.setup();
    await renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    await waitFor(() => expect(screen.getByTestId('where')).toBeInTheDocument());
    expect(screen.queryByText(/already/i)).toBeNull();
  });

  it('[US-001] [FR-001] 503 email delivery unavailable shows the service message and keeps the input', async () => {
    apiRequest.mockRejectedValueOnce(
      new ApiClientError({
        status: 503,
        code: 'EMAIL_DELIVERY_UNAVAILABLE',
        messageKey: 'emailDeliveryUnavailable',
      }),
    );
    const user = userEvent.setup();
    await renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(
      await screen.findByText('We cannot send the email right now, try again later.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Email address/)).toHaveValue('Claire@Example.com');
  });

  it('[FR-039] [US-017] offline: no request, message shown, input kept', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const user = userEvent.setup();
    await renderPage();
    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(apiRequest).not.toHaveBeenCalled();
    expect(
      await screen.findByText('You are offline, try again when connected'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Email address/)).toHaveValue('Claire@Example.com');
  });

  it('[FR-039] draft keeps e-mail and checkboxes but never the password', async () => {
    const user = userEvent.setup();
    await renderPage();
    await fill(user);
    await waitFor(() => {
      const raw = window.sessionStorage.getItem('truffe.draft.sign-up');
      expect(raw).not.toBeNull();
      expect(raw).toContain('Claire@Example.com');
      expect(raw).not.toContain(PASSWORD);
      expect(raw).not.toContain('password');
    });
  });

  it('[FR-041] a typed password marks the form as holding excluded input (update prompt confirms)', async () => {
    const user = userEvent.setup();
    await renderPage();
    expect(hasDirtyExcludedFields()).toBe(false);
    await user.type(screen.getByLabelText(/^Password/), PASSWORD);
    await waitFor(() => expect(hasDirtyExcludedFields()).toBe(true));
  });

  it('[FR-039] restores the stored draft on mount', async () => {
    window.sessionStorage.setItem(
      'truffe.draft.sign-up',
      JSON.stringify({
        email: 'back@example.com',
        acceptTerms: true,
        acceptPrivacy: false,
        ageConfirmed: false,
      }),
    );
    await renderPage();
    expect(await screen.findByDisplayValue('back@example.com')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Terms of Use/ })).toBeChecked();
    expect(screen.getByLabelText(/^Password/)).toHaveValue('');
  });

  it('[NFR-022] has no axe violations (empty and with errors)', async () => {
    const user = userEvent.setup();
    const { container } = await renderPage();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Create my account' }));
    expect(await axe(container)).toHaveNoViolations();
  });
});
