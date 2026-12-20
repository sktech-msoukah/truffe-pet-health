import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const session = vi.hoisted(() => ({ signInWithPassword: vi.fn() }));
vi.mock('../../auth/session.ts', () => session);
const auth = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../../auth/AuthProvider.tsx', () => ({ useAuth: () => ({ refresh: auth.refresh }) }));

import { AuthFlowError } from '../../auth/errors.ts';
import { initI18n } from '../../i18n/index.ts';
import { SignIn, safeReturnTo } from './SignIn.tsx';

function Where(): React.ReactElement {
  const l = useLocation();
  return <p data-testid="where">{`${l.pathname}${l.search}|${JSON.stringify(l.state)}`}</p>;
}

async function setup(path = '/sign-in', state?: unknown) {
  const i18n = await initI18n({ lng: 'en' });
  const router = createMemoryRouter(
    [
      { path: '/sign-in', element: <SignIn /> },
      { path: '*', element: <Where /> },
    ],
    {
      initialEntries: [
        {
          pathname: path.split('?')[0]!,
          search: path.includes('?') ? `?${path.split('?')[1]}` : '',
          state,
        },
      ],
    },
  );
  const view = render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return { router, view, user: userEvent.setup() };
}

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Email address'), 'Claire@Example.com');
  await user.type(screen.getByLabelText('Password'), 'whatever-pass-1');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  session.signInWithPassword.mockReset();
  auth.refresh.mockReset().mockResolvedValue(undefined);
});

describe('SignIn', () => {
  it('[US-003] [FR-007] DONE goes to /app and refreshes the session', async () => {
    session.signInWithPassword.mockResolvedValue({ step: 'DONE' });
    const { router, user } = await setup();
    await fill(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    expect(session.signInWithPassword).toHaveBeenCalledWith(
      'claire@example.com',
      'whatever-pass-1',
    );
    expect(auth.refresh).toHaveBeenCalled();
  });

  it('[US-003] [FR-011] DONE returns to the same-origin returnTo path', async () => {
    session.signInWithPassword.mockResolvedValue({ step: 'DONE' });
    const { router, user } = await setup('/sign-in?returnTo=%2Fapp%2Fsettings%2Fsecurity');
    await fill(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/settings/security'));
  });

  it('[US-003] [NFR-022] rejects an external or protocol-relative returnTo', () => {
    expect(safeReturnTo('https://evil.example')).toBe('/app');
    expect(safeReturnTo('//evil.example')).toBe('/app');
    expect(safeReturnTo('/\\evil.example')).toBe('/app');
    expect(safeReturnTo(undefined)).toBe('/app');
    expect(safeReturnTo('/app/pets?x=1')).toBe('/app/pets?x=1');
  });

  it('[FR-007] [US-003] wrong credentials show the generic message (same for every cause)', async () => {
    session.signInWithPassword.mockRejectedValue(
      new AuthFlowError({
        code: 'INVALID_CREDENTIALS',
        messageKey: 'invalidCredentials',
        needsVerification: false,
      }),
    );
    const { user } = await setup();
    await fill(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password incorrect.');
  });

  it('[FR-008] [US-003] lockout shows "Too many attempts. Try again in 15 minutes."', async () => {
    session.signInWithPassword.mockRejectedValue(
      new AuthFlowError({
        code: 'TOO_MANY_ATTEMPTS',
        messageKey: 'tooManyAttempts',
        needsVerification: false,
      }),
    );
    const { user } = await setup();
    await fill(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many attempts. Try again in 15 minutes.',
    );
  });

  it('[FR-004] [US-002] unconfirmed account → verify page with the email', async () => {
    session.signInWithPassword.mockRejectedValue(
      new AuthFlowError({
        code: 'USER_NOT_CONFIRMED',
        messageKey: 'userNotConfirmed',
        needsVerification: true,
      }),
    );
    const { router, user } = await setup();
    await fill(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/verify-email'));
    expect(router.state.location.state).toEqual({ email: 'claire@example.com' });
  });

  it('[FR-004] [US-002] CONFIRM_SIGN_UP step → verify page with the email', async () => {
    session.signInWithPassword.mockResolvedValue({ step: 'CONFIRM_SIGN_UP' });
    const { router, user } = await setup();
    await fill(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/verify-email'));
    expect(router.state.location.state).toEqual({ email: 'claire@example.com' });
  });

  it('[FR-009] [US-004] shows the password-reset notice from location state or ?reset=1', async () => {
    const a = await setup('/sign-in', { passwordReset: true });
    expect(screen.getByRole('status')).toHaveTextContent(/password/i);
    a.view.unmount();
    await setup('/sign-in?reset=1');
    expect(screen.getByRole('status')).toHaveTextContent(/password/i);
  });

  it('[FR-013] [US-006] TOTP challenge → MFA step', async () => {
    session.signInWithPassword.mockResolvedValue({ step: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' });
    const { router, user } = await setup();
    await fill(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in/mfa'));
  });

  it('[FR-004] [US-002] shows the verified, expired and reset notices', async () => {
    const a = await setup('/sign-in?verified=1');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your email address is verified. Sign in to continue.',
    );
    a.view.unmount();
    const b = await setup('/sign-in?expired=1');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Your session has expired. Sign in again.',
    );
    b.view.unmount();
  });

  it('[FR-007] empty submit shows field errors and does not call Cognito', async () => {
    const { user } = await setup();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findAllByText('This field is required.')).length).toBeGreaterThan(0);
    expect(session.signInWithPassword).not.toHaveBeenCalled();
  });

  it('[NFR-022] has no axe violations', async () => {
    const { view } = await setup('/sign-in?verified=1');
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
