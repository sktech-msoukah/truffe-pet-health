import { currentVersion } from '@truffe-pet-health/shared/legal/resolve';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import { type ReactElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../../i18n/index.ts';
import { LegalPage } from './LegalPage.tsx';
import { renderMarkdown } from './markdown.tsx';

function render(ui: ReactElement): ReturnType<typeof rtlRender> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('LegalPage', () => {
  beforeEach(async () => {
    await initI18n({ lng: 'en' });
  });

  it.each([
    ['terms', 'Terms of Use'],
    ['privacy', 'Privacy Policy'],
    ['ai-disclaimer', 'Artificial intelligence disclaimer'],
    ['legal-notice', 'Legal notice'],
    ['accessibility', 'Accessibility'],
  ] as const)(
    '[US-012] [FR-028] /legal/%s renders the current version with its label and date',
    async (slug, _title) => {
      render(<LegalPage slug={slug} />);
      expect(await screen.findByText(/^Version 1 ·/)).toBeInTheDocument();
      await waitFor(() => {
        expect(document.querySelectorAll('h2').length).toBeGreaterThan(0);
      });
      expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
      const entry = currentVersion(slug, new Date());
      expect(entry).toBeDefined();
      expect(screen.getByText(/^Version 1 ·/)).toBeInTheDocument();
      expect(screen.getByText(/Effective from/)).toBeInTheDocument();
    },
  );

  it('[FR-028] follows the UI language', async () => {
    await initI18n({ lng: 'fr' });
    render(<LegalPage slug="privacy" />);
    expect(
      await screen.findByText(/^Version 1 ·/, undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByText(/En vigueur depuis le/)).toBeInTheDocument();
  });

  it('[NFR-022] has no axe violations (tables included)', async () => {
    const { container } = render(<LegalPage slug="privacy" />);
    await waitFor(() => {
      expect(document.querySelectorAll('h2').length).toBeGreaterThan(0);
    });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('renderMarkdown', () => {
  it('[FR-028] never interprets raw HTML or unsafe links', () => {
    const { container } = render(
      renderMarkdown(
        '# T\n\n<script>alert(1)</script> [x](javascript:alert(1)) [ok](https://a.fr)',
      ),
    );
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container.textContent).toContain('<script>');
  });
});
