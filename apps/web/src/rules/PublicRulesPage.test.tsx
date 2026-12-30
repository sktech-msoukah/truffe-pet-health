import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';

const hook = vi.hoisted(() => ({ usePublicRules: vi.fn() }));
vi.mock('./api.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePublicRules: hook.usePublicRules,
}));

import { PublicRulesPage } from './PublicRulesPage.tsx';
import { RulesLink } from './RulesLink.tsx';

const version = (v: string, effectiveFrom: string) => ({
  version: v,
  effectiveFrom,
  publishedAt: '2026-01-01T10:00:00.000Z',
  coverage: { destinations: ['FR', 'GB-NIR'] },
  rules: [
    {
      ruleCode: 'RULE-RAB-3',
      title: 'Waiting period',
      text: 'A waiting period applies after the primary vaccination.',
      params: [
        { key: 'waitingDays', value: 21 },
        { key: 'species', value: ['dog', 'cat'] },
        { key: 'unknownKey', value: 'x' },
      ],
      legalBasis: ['Regulation (EU) 576/2013, art. 5'],
      links: [{ label: 'EUR-Lex', url: 'https://eur-lex.europa.eu/x' }],
      lastVerifiedOn: '2026-03-01',
    },
    {
      ruleCode: 'RULE-RAB-5',
      title: 'End of validity',
      text: 'As written in the passport.',
      params: [],
      legalBasis: [],
      links: [],
      lastVerifiedOn: null,
    },
  ],
  nationalNotes: [{ destination: 'GB-NIR', text: 'Specific notice.', legalBasis: 'Order 2021' }],
});

const published = (withUpcoming = false) => ({
  status: 'published' as const,
  packId: 'rabies-eu',
  lang: 'en' as const,
  current: version('2026-01', '2026-01-01'),
  ...(withUpcoming ? { upcoming: version('2027-01', '2099-12-31') } : {}),
});

function renderPage() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PublicRulesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const ok = (data: unknown) => ({ data, isPending: false, isError: false, refetch: vi.fn() });

describe('PublicRulesPage', () => {
  // The data part is a lazy chunk: warm it up so the first test does not pay the transform time.
  beforeAll(async () => {
    await import('./PublicRulesContent.tsx');
  }, 30_000);

  beforeEach(async () => {
    hook.usePublicRules.mockReset();
    await initI18n({ lng: 'en' });
  });

  it('[US-055] [FR-168] shows one section per rule with params, legal basis, verification and links', async () => {
    hook.usePublicRules.mockReturnValue(ok(published()));
    renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rules and sources' }),
    ).toBeInTheDocument();
    const section = await screen.findByRole('region', { name: 'Waiting period' });
    expect(within(section).getByText('Waiting period (days)')).toBeInTheDocument();
    expect(within(section).getByText('21')).toBeInTheDocument();
    expect(within(section).getByText('dog, cat')).toBeInTheDocument();
    expect(within(section).getByText('unknownKey')).toBeInTheDocument();
    expect(within(section).getByText(/Regulation \(EU\) 576\/2013/)).toBeInTheDocument();
    expect(within(section).getByText(/Last verified/)).toBeInTheDocument();
    const link = within(section).getByRole('link', { name: /EUR-Lex/ });
    expect(link).toHaveAttribute('href', 'https://eur-lex.europa.eu/x');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('external site');
    expect(screen.getByText('Not verified yet')).toBeInTheDocument();
  });

  it('[FR-170] national notes are labelled information, not evaluated', async () => {
    hook.usePublicRules.mockReturnValue(ok(published()));
    renderPage();
    const notes = await screen.findByRole('region', { name: 'National notes' });
    expect(within(notes).getByText(/Truffe does not evaluate/)).toBeInTheDocument();
    expect(within(notes).getByText('Specific notice.')).toBeInTheDocument();
  });

  it('[FR-168] shows the upcoming version block only when present', async () => {
    hook.usePublicRules.mockReturnValue(ok(published(true)));
    const { unmount } = renderPage();
    expect(await screen.findByText(/Version 2027-01 takes effect on/)).toBeInTheDocument();
    unmount();
    hook.usePublicRules.mockReturnValue(ok(published()));
    renderPage();
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByText(/takes effect on/)).not.toBeInTheDocument();
  });

  it('[FR-168] not_published shows the verification text and no rules', async () => {
    hook.usePublicRules.mockReturnValue(ok({ status: 'not_published', packId: 'p' }));
    renderPage();
    expect(await screen.findByText(/The rules are being verified/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Waiting period' })).not.toBeInTheDocument();
  });

  it('[NFR-022] loading and error states are announced, retry refetches', async () => {
    hook.usePublicRules.mockReturnValue({ data: undefined, isPending: true, isError: false });
    const { unmount } = renderPage();
    expect(await screen.findByRole('status')).toBeInTheDocument();
    unmount();
    const refetch = vi.fn();
    hook.usePublicRules.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      refetch,
    });
    renderPage();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    screen.getByRole('button', { name: 'Retry' }).click();
    expect(refetch).toHaveBeenCalled();
  });

  it('[US-055] [NFR-023] FR: requests French, strings translated, no editor name, no sign-in', async () => {
    await initI18n({ lng: 'fr' });
    hook.usePublicRules.mockReturnValue(ok(published()));
    const { container } = renderPage();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Règles et sources' }),
    ).toBeInTheDocument();
    expect(hook.usePublicRules).toHaveBeenCalledWith('fr');
    expect(container.textContent).not.toMatch(/publishedBy|editor|éditeur/i);
    expect(screen.queryByRole('link', { name: /sign in|connexion/i })).not.toBeInTheDocument();
  });

  it('[NFR-022] has no axe violations (published, 320 px layout is CSS-only)', async () => {
    hook.usePublicRules.mockReturnValue(ok(published(true)));
    const { container } = renderPage();
    await screen.findByRole('heading', { level: 1 });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-170] RulesLink points to /rules', async () => {
    render(
      <MemoryRouter>
        <RulesLink />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Rules and sources' })).toHaveAttribute(
      'href',
      '/rules',
    );
  });
});
