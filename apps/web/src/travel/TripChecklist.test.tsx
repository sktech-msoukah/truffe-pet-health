import type { TravelCheckResult } from '@truffe-pet-health/shared/api/travel';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { TripChecklist } from './TripChecklist.tsx';

vi.setConfig({ testTimeout: 40_000 });

const rules = {
  packId: 'p',
  version: '2026.1',
  selection: 'effective' as const,
  effectiveFrom: '2026-01-01',
  lastVerifiedOn: '2026-10-15',
  stale: false,
  staleRules: [],
};

const base = {
  evaluatedAt: '2026-11-28T09:00:00Z',
  overall: 'action_needed',
  reason: null,
  entry: { at: '2026-12-10T10:00:00Z', localDate: '2026-12-10', zone: 'Europe/Dublin' },
  rules,
  tripItems: [],
  pets: [
    {
      petId: 'P1',
      overall: 'action_needed',
      nationalNoteIds: ['n1'],
      items: [
        {
          item: 'passport',
          ruleCode: 'RULE-PSP-1',
          status: 'action_needed',
          reasonKey: 'missing',
          params: {},
          deadlines: [],
          actions: ['add_passport'],
        },
      ],
    },
  ],
  nationalNotes: [
    {
      noteId: 'n1',
      destination: 'IE',
      text: 'Category 1 note.',
      legalBasis: 'Order 2020',
      link: { label: 'Gov', url: 'https://gov.example/n' },
    },
  ],
  notCoveredLink: null,
} as unknown as TravelCheckResult;

async function show(result: TravelCheckResult, lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  await loadTravelI18n();
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <TripChecklist result={result} petNames={{ P1: 'Rex' }} />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('TripChecklist', () => {
  it('[US-052] [FR-163] overall word, pet checklist, DISC-4 and national notes; axe clean', async () => {
    const { container } = await show(base);
    expect(screen.getAllByText('Action needed').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Checklist for Rex' })).toBeInTheDocument();
    expect(screen.getByText(/No passport recorded: add the passport/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add the passport' })).toHaveAttribute(
      'href',
      '/app/pets/P1/edit',
    );
    expect(screen.getByRole('heading', { name: 'Information, not evaluated' })).toBeInTheDocument();
    expect(screen.getByText('Category 1 note.')).toBeInTheDocument();
    expect(screen.getByText(/Concerns Rex/)).toBeInTheDocument();
    expect(
      screen.getByText(/rules version 2026\.1 \(last verified on 15 Oct 2026\)/),
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-052] French wording', async () => {
    await show(base, 'fr');
    expect(screen.getAllByText('Action nécessaire').length).toBeGreaterThanOrEqual(0);
    expect(screen.getByRole('heading', { name: /Rex/ })).toBeInTheDocument();
  });

  it('[FR-170] rules unavailable: no result computed', async () => {
    await show({
      ...base,
      overall: 'cannot_determine',
      reason: 'rules_unavailable',
      rules: null,
      pets: [],
    });
    expect(screen.getByText('Rules being verified')).toBeInTheDocument();
    expect(screen.queryByText(/Checklist for/)).toBeNull();
  });

  it('[FR-159] not covered shows the official link and no DISC-4', async () => {
    await show({
      ...base,
      overall: 'not_covered',
      pets: [],
      nationalNotes: [],
      notCoveredLink: { label: 'EU', url: 'https://eu.example/pets' },
    });
    expect(screen.getAllByText('Not covered by Truffe').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /Official EU page/ })).toBeInTheDocument();
    expect(screen.queryByText(/Important information/)).toBeNull();
  });
});
