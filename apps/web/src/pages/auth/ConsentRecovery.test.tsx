// [US-002] [US-015] [FR-003] [FR-006] [NFR-022] consent recovery page (CL-19).
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, useLocation } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type * as client from '../../api/client.ts';
import { createQueryClient } from '../../api/queries.ts';
import { createI18n } from '../../i18n/index.ts';
import { ConsentRecovery } from './ConsentRecovery.tsx';

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof client>()),
  apiRequest,
}));
const auth = vi.hoisted(() => ({ status: 'signedIn', clear: vi.fn() }));
vi.mock('../../auth/AuthProvider.tsx', () => ({
  useAuth: () => ({ status: auth.status, clearConsentsRequired: auth.clear }),
}));

function Where(): React.ReactElement {
  const l = useLocation();
  return <p data-testid="where">{`${l.pathname}${l.search}`}</p>;
}

async function setup(from?: { pathname: string; search?: string }, lng: 'en' | 'fr' = 'en') {
  const i18n = await createI18n(lng);
  const router = createMemoryRouter(
    [
      { path: '/consents', element: <ConsentRecovery /> },
      { path: '*', element: <Where /> },
    ],
    { initialEntries: [{ pathname: '/consents', state: from ? { from } : undefined }] },
  );
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { router, view, user: userEvent.setup() };
}

async function acceptAll(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('checkbox', { name: /Terms of Use/ }));
  await user.click(screen.getByRole('checkbox', { name: /Privacy Policy/ }));
  await user.click(screen.getByRole('checkbox', { name: /15 or older/ }));
}

beforeEach(() => {
  apiRequest.mockReset();
  auth.clear.mockReset();
  auth.status = 'signedIn';
});

describe('ConsentRecovery', () => {
  it('[FR-003] [US-002] posts the consents with locale and time zone, then returns to the requested page', async () => {
    apiRequest.mockResolvedValue(undefined);
    const { router, user } = await setup({ pathname: '/app/settings/security', search: '?x=1' });
    await acceptAll(user);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/settings/security'));
    const [path, options] = apiRequest.mock.calls[0] as [
      string,
      { method: string; body: Record<string, unknown> },
    ];
    expect(path).toBe('/v1/me/consents');
    expect(options.method).toBe('POST');
    expect(options.body).toMatchObject({
      acceptTerms: true,
      acceptPrivacy: true,
      ageConfirmed: true,
      locale: 'en',
    });
    expect(typeof options.body.timeZone).toBe('string');
    expect(auth.clear).toHaveBeenCalled();
  });

  it('[FR-003] goes to /app when no page was requested', async () => {
    apiRequest.mockResolvedValue(undefined);
    const { router, user } = await setup();
    await acceptAll(user);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
  });

  it('[FR-003] [FR-006] blocks submit and shows field errors until all three are accepted', async () => {
    const { user } = await setup();
    await user.click(screen.getByRole('checkbox', { name: /Terms of Use/ }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(apiRequest).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Terms of Use' })).toHaveAttribute(
      'href',
      '/legal/terms',
    );
  });

  it('[FR-003] shows an error and stays on the page when the server fails', async () => {
    apiRequest.mockRejectedValue(new Error('boom'));
    const { router, user } = await setup();
    await acceptAll(user);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/could not save your acceptances/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/consents');
  });

  it('[FR-003] signed-out visitors go to /sign-in', async () => {
    auth.status = 'signedOut';
    const { router } = await setup();
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
  });

  it('[NFR-022] has no axe violations (en and fr)', async () => {
    const en = await setup();
    expect(await axe(en.view.container)).toHaveNoViolations();
    en.view.unmount();
    const fr = await setup(undefined, 'fr');
    expect(await axe(fr.view.container)).toHaveNoViolations();
  });
});
