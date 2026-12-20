import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const session = vi.hoisted(() => ({ requestPasswordReset: vi.fn() }));
vi.mock('../../auth/session.ts', () => session);

import { AuthFlowError, mapAuthError } from '../../auth/errors.ts';
import { initI18n } from '../../i18n/index.ts';
import { ForgotPassword } from './ForgotPassword.tsx';

async function setup() {
  const i18n = await initI18n({ lng: 'en' });
  const router = createMemoryRouter([{ path: '/', element: <ForgotPassword /> }]);
  const view = render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
  return { ...view, user: userEvent.setup() };
}

const flowError = (name: string): AuthFlowError => {
  const e = new Error(name);
  e.name = name;
  return new AuthFlowError(mapAuthError(e));
};

beforeEach(() => {
  session.requestPasswordReset.mockReset();
});

describe('ForgotPassword', () => {
  it('[US-004] [FR-009] shows the neutral confirmation after a successful request', async () => {
    session.requestPasswordReset.mockResolvedValue(undefined);
    const { user } = await setup();
    await user.type(screen.getByLabelText('Email address'), 'Ada@Example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText(/has just been sent/)).toBeInTheDocument();
    expect(session.requestPasswordReset).toHaveBeenCalledWith('ada@example.com');
  });

  it('[US-004] [FR-009] gives the same confirmation for an unknown user or any other error', async () => {
    session.requestPasswordReset.mockRejectedValue(flowError('UserNotFoundException'));
    const { user } = await setup();
    await user.type(screen.getByLabelText('Email address'), 'nobody@example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText(/has just been sent/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('[US-004] [FR-009] shows "cannot send the email" only for the global email cap', async () => {
    session.requestPasswordReset.mockRejectedValue(flowError('LimitExceededException'));
    const { user } = await setup();
    await user.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText(/We cannot send the email right now/)).toBeInTheDocument();
    expect(screen.queryByText(/has just been sent/)).not.toBeInTheDocument();
  });

  it('[FR-009] rejects an invalid email without calling Cognito', async () => {
    const { user } = await setup();
    await user.type(screen.getByLabelText('Email address'), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findAllByText('Enter a valid email address')).not.toHaveLength(0);
    expect(session.requestPasswordReset).not.toHaveBeenCalled();
  });

  it('[NFR-022] has no axe violations, including after the confirmation', async () => {
    session.requestPasswordReset.mockResolvedValue(undefined);
    const { container, user } = await setup();
    expect(await axe(container)).toHaveNoViolations();
    await user.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send code' }));
    await waitFor(() => expect(screen.getByText(/has just been sent/)).toBeInTheDocument());
    expect(await axe(container)).toHaveNoViolations();
  });
});
