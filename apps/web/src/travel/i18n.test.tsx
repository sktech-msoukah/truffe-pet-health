import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import { initI18n, getI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { loadTravelPage, createTravelRoutes } from './routes.ts';

describe('[FR-158] [NFR-022] lazy travel catalogues (D13)', () => {
  beforeAll(async () => {
    await initI18n({ lng: 'en' });
  });

  it('[FR-158] travel and rules-travel are absent until loaded, then registered once', async () => {
    const i18n = getI18n();
    expect(i18n.hasResourceBundle('en', 'travel')).toBe(false);
    await Promise.all([loadTravelI18n(), loadTravelI18n()]);
    expect(await loadTravelI18n()).toBeUndefined();
    expect(i18n.hasResourceBundle('fr', 'travel')).toBe(true);
    expect(i18n.hasResourceBundle('en', 'travel')).toBe(true);
    // Merged into `rules` without overwriting the 009 keys.
    expect(i18n.exists('rules:public.title')).toBe(true);
    expect((i18n.getResourceBundle('en', 'rules') as { check?: unknown }).check).toBeDefined();
  });

  it('[FR-158] a page renders translated text after the loader', async () => {
    const Page = await loadTravelPage('list')();
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter>
          <I18nextProvider i18n={getI18n()}>
            <Page />
          </I18nextProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'My trips' })).toBeTruthy();
  });

  it('[FR-158] the four trip routes are lazy', () => {
    const paths = createTravelRoutes().map((r) => r.path);
    expect(paths).toEqual(['trips', 'trips/new', 'trips/check', 'trips/:tripId']);
  });
});
