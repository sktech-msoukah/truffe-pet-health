// Shared render helper for the T026 tests: EN catalogue, fresh query client, memory router.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { initI18n } from '../i18n/index.ts';

export async function renderApp(
  ui: ReactElement,
  options: { client?: QueryClient; route?: string } = {},
): Promise<ReturnType<typeof render> & { client: QueryClient }> {
  const i18n = await initI18n({ lng: 'en' });
  const client =
    options.client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[options.route ?? '/']}>{ui}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return Object.assign(view, { client });
}
