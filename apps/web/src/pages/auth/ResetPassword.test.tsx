import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const session = vi.hoisted(() => ({ confirmPasswordReset: vi.fn() }));
vi.mock('../../auth/session.ts', () => session);

import { AuthFlowError, mapAuthError } from '../../auth/errors.ts';
import { initI18n } from '../../i18n/index.ts';
import { ResetPassword } from './ResetPassword.tsx';

async function setup() {
  const i18n = await initI18n({ lng: 'en' });
  const router = createMemoryRouter(
    [
      { path: '/reset-password', element: <ResetPassword /> },
      { path: '/sign-in', element: <h1>signin page</h1> },
    ],
    { initialEntries: [{ pathname: '/reset-password', state: { email: 'ada@example.com' } }] },
  );
  const view = render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return { ...view, router, user: userEvent.setup() };
}

const flowError = (name: string): AuthFlowError => {
  const e = new Error(name);
  e.name = name;
  return new AuthFlowError(mapAuthError(e));
};

async function fill(user: ReturnType<typeof userEvent.setup>, password = 'Correct-horse-9battery') {
  await user.type(screen.getByLabelText('Verification code'), '123456');
  await user.type(screen.getByLabelText('New password', { selector: 'input' }), password);
  await user.click(screen.getByRole('button', { name: 'Change password' }));
}

beforeEach(() => {
  session.confirmPasswordReset.mockReset();
});

describe('ResetPassword', () => {
  it('[US-004] [FR-009] confirms the reset and goes to sign-in with the password-changed state', async () => {
    session.confirmPasswordReset.mockResolvedValue(undefined);
    const { user, router } = await setup();
    await fill(user);
    expect(await screen.findByRole('heading', { name: 'signin page' })).toBeInTheDocument();
    expect(session.confirmPasswordReset).toHaveBeenCalledWith(
      'ada@example.com',
      '123456',
      'Correct-horse-9battery',
    );
    expect(router.state.location.state).toEqual({ passwordReset: true });
  });

  it('[FR-009] ExpiredCodeException offers to request a new code', async () => {
    session.confirmPasswordReset.mockRejectedValue(flowError('ExpiredCodeException'));
    const { user } = await setup();
    await fill(user);
    expect(
      await screen.findByText('This code has expired. Request a new one.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request a new code' })).toHaveAttribute(
      'href',
      '/forgot-password',
    );
  });

  it('[FR-002] [CL-05] enforces the letter rule client side and updates the live checklist', async () => {
    const { user } = await setup();
    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.type(screen.getByLabelText('New password', { selector: 'input' }), '123456789012');
    const letter = screen.getByText('at least one letter').closest('li');
    expect(letter).toHaveAttribute('data-met', 'false');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findAllByText(/needs at least 12 characters/)).not.toHaveLength(0);
    expect(session.confirmPasswordReset).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('New password', { selector: 'input' }), 'a');
    expect(letter).toHaveAttribute('data-met', 'true');
  });

  it('[FR-009] shows a field error for an incorrect code', async () => {
    session.confirmPasswordReset.mockRejectedValue(flowError('CodeMismatchException'));
    const { user } = await setup();
    await fill(user);
    expect((await screen.findAllByText(/Incorrect code/)).length).toBeGreaterThan(0);
  });

  it('[NFR-022] has no axe violations, also with errors displayed', async () => {
    const { container, user } = await setup();
    expect(await axe(container)).toHaveNoViolations();
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    await screen.findByRole('alert');
    expect(await axe(container)).toHaveNoViolations();
  });
});
