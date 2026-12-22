import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { ExportReadyBanner } from './ExportReadyBanner.tsx';

const auth = vi.hoisted(() => ({ useAuth: vi.fn() }));
vi.mock('../auth/AuthProvider.tsx', () => auth);

async function show(value: unknown) {
  auth.useAuth.mockReturnValue(value);
  const i18n = await initI18n({ lng: 'en' });
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <ExportReadyBanner />
      </MemoryRouter>
    </I18nextProvider>,
  );
}

describe('ExportReadyBanner', () => {
  it('[US-010] [FR-021] links to the export row when the session has a ready export', async () => {
    const { container } = await show({
      status: 'signedIn',
      account: { exportReady: { exportId: 'E1', availableUntil: '2027-01-01T00:00:00Z' } },
    });
    const link = screen.getByRole('link', { name: 'Go to my export' });
    expect(link.getAttribute('href')).toBe('/app/settings/privacy?export=E1');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-010] [FR-021] renders nothing without a ready export', async () => {
    const { container } = await show({ status: 'signedIn', account: {} });
    expect(container.textContent).toBe('');
  });
});
