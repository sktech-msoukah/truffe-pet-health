// Shared render helper of the documents screen tests (i18n, query client with a session, router).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { queryKeys } from '../api/queries.ts';
import { initI18n } from '../i18n/index.ts';

export const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
export const PET2 = '01HYYYYYYYYYYYYYYYYYYYYYYY';
export const docId = (n: number): string => `01JAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;

export function doc(n: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    docId: docId(n),
    title: `Document ${String(n)}`,
    docType: 'invoice',
    docDate: '2026-11-28',
    petIds: [PET],
    status: 'available',
    createdAt: '2026-11-28T10:00:00Z',
    updatedAt: '2026-11-28T10:00:00Z',
    version: 1,
    ...extra,
  };
}

export const petsPage = {
  items: [
    {
      petId: PET,
      name: 'Rex',
      species: 'dog',
      status: 'active',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    {
      petId: PET2,
      name: 'Mina',
      species: 'cat',
      status: 'active',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ],
  limits: { activePets: 2, maxActivePets: 20 },
};

const MB = 1_048_576;
export const usageOf = (usedMb: number): { usedBytes: number; quotaBytes: number } => ({
  usedBytes: usedMb * MB,
  quotaBytes: 500 * MB,
});

export function Where(): ReactElement {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

export async function renderWithApp(
  ui: ReactElement,
  options: { url?: string; path?: string; lng?: 'en' | 'fr' } = {},
): Promise<ReturnType<typeof render>> {
  const lng = options.lng ?? 'en';
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, {
    sub: 'u',
    status: 'active',
    language: lng,
    timeZone: 'Europe/Paris',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: [],
    pendingAcceptances: [],
    mfaResetPending: false,
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[options.url ?? '/app/documents']}>
          <Routes>
            <Route path={options.path ?? '/app/documents'} element={ui} />
          </Routes>
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
