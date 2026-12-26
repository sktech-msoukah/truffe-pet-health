// Shared fixtures and render helper of the dashboard tests (synthetic data only).
import {
  type DashboardItem,
  type DashboardResponse,
} from '@truffe-pet-health/shared/api/dashboard';
import { type PetSummary } from '@truffe-pet-health/shared/api/pets';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router';
import { initI18n } from '../i18n/index.ts';

export const REX = '01HZZZZZZZZZZZZZZZZZZZZZZA';
export const MINA = '01HZZZZZZZZZZZZZZZZZZZZZZB';
export const SERIES = '01HZZZZZZZZZZZZZZZZZZZZZZC';
export const RECORD = '01HZZZZZZZZZZZZZZZZZZZZZZD';
export const OCC = `${SERIES}.${SERIES}.202703`;

export const rex: PetSummary = {
  petId: REX,
  name: 'Rex',
  species: 'dog',
  status: 'active',
  updatedAt: '2027-01-01T10:00:00Z',
};
export const mina: PetSummary = {
  petId: MINA,
  name: 'Mina',
  species: 'cat',
  status: 'active',
  updatedAt: '2027-01-01T10:00:00Z',
};

export function item(partial: Partial<DashboardItem> = {}): DashboardItem {
  return {
    id: 'item-1',
    kind: 'reminder',
    occurrenceId: OCC,
    seriesId: SERIES,
    petId: REX,
    category: 'antiparasitic',
    title: 'Deworming',
    dueDate: '2027-02-27',
    state: 'overdue',
    version: 1,
    actions: ['done', 'snooze', 'open'],
    ...partial,
  };
}

export function dashboard(partial: Partial<DashboardResponse> = {}): DashboardResponse {
  return {
    today: '2027-03-01',
    pets: [
      { petId: REX, rabies: { status: 'unknown' }, overdueCount: 2, next: [item({ id: 'n1' })] },
      { petId: MINA, rabies: { status: 'unknown' }, overdueCount: 0, next: [] },
    ],
    hasArchivedPets: false,
    needsAttention: [item()],
    upcoming: [],
    ...partial,
  };
}

function Where(): ReactElement {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
}

export async function show(
  ui: ReactElement,
  lng: 'en' | 'fr' = 'en',
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
): Promise<ReturnType<typeof render> & { client: QueryClient }> {
  const i18n = await initI18n({ lng });
  const result = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/app']}>
          {ui}
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return Object.assign(result, { client });
}
