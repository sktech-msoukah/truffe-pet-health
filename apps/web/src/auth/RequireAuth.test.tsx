import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { initI18n } from '../i18n/index.ts';
import { RequireAuth } from './RequireAuth.tsx';

const auth = vi.hoisted(() => ({ useAuth: vi.fn() }));
vi.mock('./AuthProvider.tsx', () => auth);

const base = {
  status: 'signedIn',
  sessionExpired: false,
  consentsRequired: false,
  acceptanceRequired: false,
  clearAcceptanceRequired: vi.fn(),
};

async function show(value: object, path = '/app') {
  auth.useAuth.mockReturnValue({ ...base, ...value });
  const i18n = await initI18n({ lng: 'en' });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <RequireAuth>
            <p>app content</p>
          </RequireAuth>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('RequireAuth gates', () => {
  it('[US-014] [FR-031] a verified user with a pending DISC-1 sees the gate before /app', async () => {
    await show({
      acceptanceRequired: true,
      account: { pendingAcceptances: [{ docType: 'disc1', seq: 1 }] },
    });
    expect(
      await screen.findByRole('button', { name: 'I understand' }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.queryByText('app content')).toBeNull();
  });

  it('[US-013] [FR-029] pending Terms/Privacy show the acceptance gate', async () => {
    await show({
      acceptanceRequired: true,
      account: { pendingAcceptances: [{ docType: 'terms', seq: 2 }] },
    });
    expect(await screen.findByRole('button', { name: 'I accept' })).toBeTruthy();
  });

  it('[US-013] [FR-029] no pending documents renders the page', async () => {
    await show({ account: { pendingAcceptances: [] } });
    expect(screen.getByText('app content')).toBeTruthy();
  });
});
