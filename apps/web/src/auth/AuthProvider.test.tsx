import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { Hub } from 'aws-amplify/utils';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, Link } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';

const session = vi.hoisted(() => ({
  hasSession: vi.fn(),
  clearLocalSession: vi.fn(),
  ensureAmplify: vi.fn(() => Promise.resolve()),
  signOutThisDevice: vi.fn(),
}));
vi.mock('./session-core.ts', () => session);
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { notifyConsentsRequired, notifyUnauthorized } from '../api/client.ts';
import { createQueryClient } from '../api/queries.ts';
import { currentLang, initI18n } from '../i18n/index.ts';
import { AuthProvider, useAuth } from './AuthProvider.tsx';
import { RequireAuth } from './RequireAuth.tsx';

function Status(): React.ReactElement {
  const { status, sessionExpired } = useAuth();
  return (
    <p data-testid="s">
      {status}:{String(sessionExpired)}
    </p>
  );
}

async function setup(path = '/app') {
  const i18n = await initI18n({ lng: 'fr' });
  const router = createMemoryRouter(
    [
      {
        path: '/app',
        element: (
          <RequireAuth>
            <h1>private</h1>
            <Status />
          </RequireAuth>
        ),
      },
      { path: '/consents', element: <h1>consents</h1> },
      {
        path: '/sign-in',
        element: (
          <>
            <h1>signin</h1>
            <Status />
            <Link to="/app">x</Link>
          </>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={createQueryClient()}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { i18n, router };
}

beforeEach(() => {
  session.hasSession.mockReset();
  session.signOutThisDevice.mockReset();
  api.apiRequest.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '');
});

describe('AuthProvider', () => {
  it('[FR-011] [US-003] stays signed in across restarts when Amplify holds a session', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    await setup();
    expect(await screen.findByRole('heading', { name: 'private' })).toBeInTheDocument();
    expect(screen.getByTestId('s')).toHaveTextContent('signedIn:false');
  });

  it('[FR-007] [US-003] redirects a signed-out visitor to /sign-in', async () => {
    session.hasSession.mockResolvedValue(false);
    const { router } = await setup();
    expect(await screen.findByRole('heading', { name: 'signin' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('[FR-011] expired refresh token (Hub tokenRefresh_failure) → signedOut with session expired', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    const { router } = await setup();
    await screen.findByRole('heading', { name: 'private' });
    act(() => {
      Hub.dispatch('auth', { event: 'tokenRefresh_failure', data: new Error('x') });
    });
    await screen.findByRole('heading', { name: 'signin' });
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(router.state.location.search).toBe('?expired=1');
    expect(screen.getByTestId('s')).toHaveTextContent('signedOut:true');
    expect(session.clearLocalSession).toHaveBeenCalled(); // stale tokens dropped (m5)
  });

  it('[FR-011] [US-003] boot refresh failing (Hub event during the session check) → /sign-in?expired=1', async () => {
    // Order 1: the revoked refresh token is detected by the boot check itself.
    session.hasSession.mockImplementation(() => {
      Hub.dispatch('auth', { event: 'tokenRefresh_failure', data: new Error('revoked') });
      return Promise.resolve(false);
    });
    const { router } = await setup();
    expect(await screen.findByRole('heading', { name: 'signin' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('?expired=1');
  });

  it('[FR-011] [US-003] API 401 after a refresh attempt → /sign-in?expired=1 (order 2)', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    const { router } = await setup();
    await screen.findByRole('heading', { name: 'private' });
    act(() => {
      notifyUnauthorized();
    });
    await screen.findByRole('heading', { name: 'signin' });
    expect(router.state.location.search).toBe('?expired=1');
  });

  it('[FR-011] [US-003] Amplify clearing the tokens (Hub signedOut) before the refresh failure still ends expired', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    const { router } = await setup();
    await screen.findByRole('heading', { name: 'private' });
    act(() => {
      Hub.dispatch('auth', { event: 'signedOut' });
    });
    await screen.findByRole('heading', { name: 'signin' });
    expect(router.state.location.search).toBe('?expired=1');
  });

  it('[FR-011] [US-003] Hub signedOut during the boot check (stored session lost) → expired', async () => {
    session.hasSession.mockImplementation(() => {
      Hub.dispatch('auth', { event: 'signedOut' });
      return Promise.resolve(false);
    });
    const { router } = await setup();
    expect(await screen.findByRole('heading', { name: 'signin' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('?expired=1');
  });

  it('[FR-011] [US-003] a reload after the session was expired (tokens already cleared) keeps expired=1', async () => {
    // Order 3: expire() ran in the previous page load; this one finds no tokens at all.
    window.history.replaceState({ truffeSessionExpired: true }, '');
    session.hasSession.mockResolvedValue(false);
    const { router } = await setup();
    expect(await screen.findByRole('heading', { name: 'signin' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('?expired=1');
  });

  it('[FR-007] [US-003] the expired marker is cleared once signed in again', async () => {
    window.history.replaceState({ truffeSessionExpired: true }, '');
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    await setup();
    expect(await screen.findByRole('heading', { name: 'private' })).toBeInTheDocument();
    expect(
      (window.history.state as { truffeSessionExpired?: boolean } | null)?.truffeSessionExpired,
    ).toBeUndefined();
  });

  it('[FR-033] [US-015] account language en overrides browser language fr', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'en' });
    const { i18n } = await setup();
    expect(currentLang(i18n)).toBe('fr');
    await waitFor(() => {
      expect(currentLang(i18n)).toBe('en');
    });
    expect(document.documentElement.lang).toBe('en');
    expect(api.apiRequest).toHaveBeenCalledWith('/v1/me/session', expect.anything());
  });

  it('[FR-010] [US-005] signOut clears the session and goes to /sign-in', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    session.signOutThisDevice.mockResolvedValue(undefined);
    function Out(): React.ReactElement {
      const { signOut } = useAuth();
      return <button onClick={() => void signOut()}>out</button>;
    }
    const i18n = await initI18n({ lng: 'fr' });
    const router = createMemoryRouter(
      [
        {
          path: '/app',
          element: (
            <RequireAuth>
              <Out />
            </RequireAuth>
          ),
        },
        { path: '/sign-in', element: <h1>signin</h1> },
      ],
      { initialEntries: ['/app'] },
    );
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={createQueryClient()}>
          <AuthProvider>
            <RouterProvider router={router} />
          </AuthProvider>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    const button = await screen.findByRole('button', { name: 'out' });
    button.click();
    expect(await screen.findByRole('heading', { name: 'signin' })).toBeInTheDocument();
    expect(session.signOutThisDevice).toHaveBeenCalledTimes(1);
  });

  it('[FR-003] [US-002] consents_missing sends the protected page to /consents with the requested location', async () => {
    session.hasSession.mockResolvedValue(true);
    api.apiRequest.mockResolvedValue({ language: 'fr' });
    const { router } = await setup();
    await screen.findByRole('heading', { name: 'private' });
    act(() => {
      notifyConsentsRequired();
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/consents'));
    expect((router.state.location.state as { from: { pathname: string } }).from.pathname).toBe(
      '/app',
    );
  });
});
