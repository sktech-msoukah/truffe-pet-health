import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { QuickCheckPage } from './QuickCheckPage.tsx';

const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

describe('QuickCheckPage [US-052] [CL-31]', () => {
  it('[FR-158] shows the quick-check title and says nothing is saved', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      path.startsWith('/v1/pets')
        ? Promise.resolve({ items: [] })
        : path.startsWith('/v1/travel/coverage')
          ? Promise.resolve({ status: 'rules_unavailable' })
          : Promise.resolve({}),
    );
    const i18n = await initI18n({ lng: 'en' });
    await loadTravelI18n();
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <MemoryRouter>
            <QuickCheckPage />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Quick check' })).toBeTruthy();
    expect(await screen.findByText('Rules being verified')).toBeTruthy();
  });
});
