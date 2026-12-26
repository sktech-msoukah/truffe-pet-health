// Shared fixtures and render helper of the pet profile health section tests (synthetic data only).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { queryKeys } from '../../api/queries.ts';
import { initI18n } from '../../i18n/index.ts';

export const PET = '01HZZZZZZZZZZZZZZZZZZZZZZA';
export const REC1 = '01JAAAAAAAAAAAAAAAAAAAAA01';
export const REC2 = '01JAAAAAAAAAAAAAAAAAAAAA02';
export const REC3 = '01JAAAAAAAAAAAAAAAAAAAAA03';

export function health(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    today: '2026-12-25',
    vaccinations: [],
    conditions: [],
    courses: [],
    rabies: { status: 'unknown' },
    ...extra,
  };
}

export async function renderHealth(
  ui: ReactElement,
  lng: 'en' | 'fr' = 'en',
): Promise<RenderResult> {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, {
    sub: 'u',
    status: 'active',
    language: lng,
    timeZone: 'UTC',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: [],
    pendingAcceptances: [],
    mfaResetPending: false,
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
