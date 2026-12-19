// Shared render helper for the settings tests (EN catalogue, fresh query client).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { type ReactElement } from 'react';
import { initI18n } from '../../i18n/index.ts';

export async function renderEn(ui: ReactElement): Promise<ReturnType<typeof render>> {
  window.localStorage.clear();
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </I18nextProvider>,
  );
}
