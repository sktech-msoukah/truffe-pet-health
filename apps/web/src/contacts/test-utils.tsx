// Shared fixtures and render helper of the contact tests (synthetic data only).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { initI18n } from '../i18n/index.ts';

export const PET = '01HZZZZZZZZZZZZZZZZZZZZZZA';
export const PET2 = '01HZZZZZZZZZZZZZZZZZZZZZZB';
export const C1 = '01JAAAAAAAAAAAAAAAAAAAAA01';
export const C2 = '01JAAAAAAAAAAAAAAAAAAAAA02';
export const C3 = '01JAAAAAAAAAAAAAAAAAAAAA03';

export function contact(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contactId: C1,
    clinicName: 'Clinique du Parc',
    vetName: 'Dr Martin',
    phone: '04 78 00 00 00',
    phoneE164: '+33478000000',
    email: 'clinique@example.org',
    address: '12 rue des Lilas\n69000 Lyon',
    website: 'https://example.org',
    emergency: false,
    primaryForPetIds: [],
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z',
    version: 2,
    ...extra,
  };
}

export const ACTIVE_PETS = {
  items: [
    {
      petId: PET,
      name: 'Rex',
      species: 'dog',
      status: 'active',
      updatedAt: '2026-01-01T10:00:00Z',
    },
    {
      petId: PET2,
      name: 'Mina',
      species: 'cat',
      status: 'active',
      updatedAt: '2026-01-01T10:00:00Z',
    },
  ],
  limits: { activePets: 2, maxActivePets: 5 },
};

function Location(): ReactElement {
  const location = useLocation();
  return <p data-testid="location">{location.pathname}</p>;
}

export async function renderRoute(
  element: ReactElement,
  path: string,
  url: string,
  lng: 'en' | 'fr' = 'en',
): Promise<RenderResult> {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path={path} element={element} />
            <Route path="*" element={<Location />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
