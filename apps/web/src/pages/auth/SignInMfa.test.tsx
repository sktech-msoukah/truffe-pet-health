import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const session = vi.hoisted(() => ({ confirmTotpSignIn: vi.fn() }));
vi.mock('../../auth/session.ts', () => session);
const auth = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../../auth/AuthProvider.tsx', () => ({ useAuth: () => ({ refresh: auth.refresh }) }));

import { AuthFlowError } from '../../auth/errors.ts';
import { initI18n } from '../../i18n/index.ts';
import { SignInMfa } from './SignInMfa.tsx';

function Where(): React.ReactElement {
  const l = useLocation();
  return <p data-testid="where">{`${l.pathname}${l.search}`}</p>;
}

async function setup(state?: unknown) {
  const i18n = await initI18n({ lng: 'en' });
  const router = createMemoryRouter(
    [
      { path: '/sign-in/mfa', element: <SignInMfa /> },
      { path: '*', element: <Where /> },
    ],
    { initialEntries: [{ pathname: '/sign-in/mfa', state }] },
  );
  const view = render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return { router, view, user: userEvent.setup() };
}

const submit = async (user: ReturnType<typeof userEvent.setup>, code = '123456') => {
  await user.type(screen.getByLabelText('Authenticator app code'), code);
  await user.click(screen.getByRole('button', { name: 'Confirm' }));
};

beforeEach(() => {
  session.confirmTotpSignIn.mockReset();
  auth.refresh.mockReset().mockResolvedValue(undefined);
});

describe('SignInMfa', () => {
  it('[FR-013] [US-006] a valid code completes sign-in and goes to /app', async () => {
    session.confirmTotpSignIn.mockResolvedValue({ step: 'DONE' });
    const { router, user } = await setup();
    await submit(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
    expect(session.confirmTotpSignIn).toHaveBeenCalledWith('123456');
    expect(auth.refresh).toHaveBeenCalled();
  });

  it('[FR-013] [US-006] keeps the returnTo chosen before the challenge', async () => {
    session.confirmTotpSignIn.mockResolvedValue({ step: 'DONE' });
    const { router, user } = await setup({ returnTo: '/app/pets' });
    await submit(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/pets'));
  });

  it('[FR-013] [US-006] a wrong code is refused and the user stays on the step', async () => {
    session.confirmTotpSignIn.mockRejectedValue(
      new AuthFlowError({
        code: 'CODE_MISMATCH',
        messageKey: 'codeMismatch',
        needsVerification: false,
      }),
    );
    const { router, user } = await setup();
    await submit(user);
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect code.');
    expect(router.state.location.pathname).toBe('/sign-in/mfa');
  });

  it('[FR-013] [FR-007] an expired challenge restarts sign-in with the expired notice', async () => {
    session.confirmTotpSignIn.mockRejectedValue(
      new AuthFlowError({
        code: 'INVALID_CREDENTIALS',
        messageKey: 'invalidCredentials',
        needsVerification: false,
      }),
    );
    const { router, user } = await setup();
    await submit(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    expect(router.state.location.search).toBe('?expired=1');
  });

  it('[FR-013] a code that is not 6 digits is rejected client side', async () => {
    const { user } = await setup();
    await submit(user, '123');
    expect((await screen.findAllByText('Enter the 6-digit code.')).length).toBeGreaterThan(0);
    expect(session.confirmTotpSignIn).not.toHaveBeenCalled();
  });

  it('[NFR-022] has no axe violations', async () => {
    const { view } = await setup();
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
