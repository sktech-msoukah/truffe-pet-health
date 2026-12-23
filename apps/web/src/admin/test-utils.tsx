// Shared helpers of the back-office tests (EN catalogue, seeded session, memory router).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { queryKeys } from '../api/queries.ts';
import { initI18n } from '../i18n/index.ts';

export const STAFF_ID = '11111111-1111-4111-8111-111111111111';
export const USER_ID = '22222222-2222-4222-8222-222222222222';

export function session(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: STAFF_ID,
    status: 'active',
    language: 'en',
    timeZone: 'America/New_York',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: ['support'],
    pendingAcceptances: [],
    mfaResetPending: false,
    ...overrides,
  };
}

export function userMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    userId: USER_ID,
    createdAt: '2026-03-01T15:00:00Z',
    verification: 'confirmed',
    lastSignInAt: null,
    status: 'active',
    counts: { pets: 2, documents: 3, imports: 0 },
    quota: { used: 1, limit: 5, month: '2026-12' },
    emailDeliveryStatus: 'delivering',
    mfaEnabled: true,
    roles: [],
    ...overrides,
  };
}

export async function renderAdmin(
  ui: ReactElement,
  options: { path?: string; route?: string; session?: Record<string, unknown> } = {},
): Promise<ReturnType<typeof render>> {
  window.localStorage.clear();
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (options.session) client.setQueryData(queryKeys.session, options.session);
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[options.path ?? '/']}>
          <Routes>
            <Route path={options.route ?? '*'} element={ui} />
            <Route path="/admin/users/:userId" element={<p>DETAIL PAGE</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
