import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { session } from '../admin/test-utils.tsx';
import { initI18n } from '../i18n/index.ts';
import { MfaResetBanner } from './MfaResetBanner.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

beforeEach(() => {
  api.apiRequest.mockReset();
});

async function renderBanner(pending: boolean) {
  api.apiRequest.mockResolvedValue(session({ mfaResetPending: pending }));
  const i18n = await initI18n({ lng: 'en' });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <MfaResetBanner />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('MfaResetBanner', () => {
  it('[FR-192] [US-007] a pending MFA reset shows the notice with a link to the security settings', async () => {
    const { container } = await renderBanner(true);
    expect(await screen.findByText(/reset two-factor authentication/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open security settings' })).toHaveAttribute(
      'href',
      '/app/settings/security',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-192] no pending reset renders nothing', async () => {
    const { container } = await renderBanner(false);
    await vi.waitFor(() => expect(api.apiRequest).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
