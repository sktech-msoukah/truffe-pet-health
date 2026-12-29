import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { Disc4 } from './Disc4.tsx';

vi.setConfig({ testTimeout: 40_000 });

async function show(rules: Parameters<typeof Disc4>[0]['rules'], lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Disc4 rules={rules} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('Disc4', () => {
  it('[FR-154] [FR-170] shows the version and the last verification date in the user format; axe clean', async () => {
    const { container } = await show({
      version: '2026.1',
      lastVerifiedOn: '2026-10-15',
      selection: 'effective',
    });
    expect(
      screen.getByRole('complementary', { name: 'Important information' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/rules version 2026\.1 \(last verified on 15 Oct 2026\)/),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Rules and sources' })).toHaveAttribute(
      'href',
      '/rules',
    );
    expect(screen.queryByText(/no version was in force/)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-170] no verification date recorded', async () => {
    await show({ version: '2026.1', lastVerifiedOn: null, selection: 'effective' });
    expect(screen.getByText(/no verification recorded/)).toBeInTheDocument();
  });

  it('[FR-153] the fallback label when no version was in force on the date', async () => {
    await show({ version: '2026.1', lastVerifiedOn: '2026-10-15', selection: 'current_fallback' });
    expect(
      screen.getByText('Current rules version (no version was in force on that date)'),
    ).toBeInTheDocument();
  });

  it('[NFR-023] French wording', async () => {
    await show({ version: '2026.1', lastVerifiedOn: '2026-10-15', selection: 'effective' }, 'fr');
    expect(
      screen.getByRole('complementary', { name: 'Information importante' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/dernière vérification le 15\/10\/2026/)).toBeInTheDocument();
  });
});
