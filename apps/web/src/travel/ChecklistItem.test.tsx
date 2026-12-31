import type { ChecklistItem } from '@truffe-pet-health/shared/api/travel';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { ChecklistItems, actionPath } from './ChecklistItem.tsx';
import { loadTravelI18n } from './i18n.ts';

vi.setConfig({ testTimeout: 40_000 });

const rule = {
  code: 'RULE-ECH-1' as const,
  version: '2026.1',
  lastVerifiedOn: '2026-10-15',
  stale: false,
  citations: ['Reg. 576/2013'],
  links: [{ label: 'EUR-Lex', url: 'https://eur-lex.europa.eu/x' }],
};

function item(over: Partial<ChecklistItem>): ChecklistItem {
  return {
    item: 'echinococcus',
    ruleCode: 'RULE-ECH-1',
    status: 'action_needed',
    reasonKey: 'missing',
    params: {
      windowStart: '2026-12-09T10:00:00Z',
      windowEnd: '2026-12-11T10:00:00Z',
      zone: 'Europe/Dublin',
    },
    deadlines: [{ kind: 'window_start', at: '2026-12-09T10:00:00Z' }],
    actions: ['record_treatment', 'discuss_with_vet'],
    rule,
    ...over,
  };
}

async function show(items: ChecklistItem[], lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  await loadTravelI18n();
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChecklistItems items={items} label="Checklist" petId="P1" zone="Europe/Dublin" />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

describe('ChecklistItems', () => {
  it('[FR-160] [FR-163] each status is shown as a word', async () => {
    await show([
      item({ status: 'pass', reasonKey: 'pass', deadlines: [], actions: [] }),
      item({ status: 'fail' }),
      item({ status: 'cannot_determine' }),
      item({ status: 'not_required', reasonKey: 'direct_movement', actions: [] }),
      item({ status: 'action_needed' }),
    ]);
    for (const word of [
      'Appears ready',
      'Not ready',
      'Cannot determine',
      'Not required',
      'Action needed',
    ])
      expect(screen.getAllByText(word).length).toBeGreaterThan(0);
  });

  it('[US-052] [FR-161] sentence with the window in the destination zone, deadline, action link', async () => {
    const { container } = await show([item({})]);
    expect(
      screen.getByText(/Echinococcus treatment by a vet between 09 Dec 2026 10:00/),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/Dublin time/).length).toBeGreaterThan(0);
    expect(screen.getByText(/treatment window opens on 09 Dec 2026 10:00/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Record a treatment' })).toHaveAttribute(
      'href',
      '/app/pets/P1/records/new',
    );
    expect(screen.getByText('To discuss with your vet')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-053] [FR-161] French sentence', async () => {
    await show([item({})], 'fr');
    expect(screen.getAllByText(/échinocoque/i).length).toBeGreaterThan(0);
  });

  it('[FR-162] [FR-170] legal basis, version, last verification, link and stale warning', async () => {
    await show([item({ rule: { ...rule, stale: true } })]);
    expect(screen.getByText(/Reg\. 576\/2013/)).toBeInTheDocument();
    expect(screen.getByText(/Rules version 2026\.1/)).toBeInTheDocument();
    expect(screen.getByText(/Last verified on 15 Oct 2026/)).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Checklist' });
    expect(within(list).getByRole('link', { name: 'EUR-Lex' })).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('status')).toHaveTextContent(/outdated|verified|check/i);
  });

  it('[US-053] rabies expiring during the stay shows the warning once', async () => {
    await show([
      item({
        item: 'rabies_return',
        ruleCode: 'RULE-TRV-2',
        reasonKey: 'rabies_expires_during_stay',
        params: { validUntil: '2027-01-10' },
        warning: 'rabies_expires_during_stay',
        deadlines: [],
        actions: [],
        rule: undefined,
      }),
    ]);
    expect(screen.getAllByText(/validity ends on 10 Jan 2027/)).toHaveLength(1);
  });

  it('[FR-160] action paths', () => {
    expect(actionPath('import_passport', undefined)).toBe('/app/imports/new');
    expect(actionPath('add_vaccination', 'P1')).toBe('/app/pets/P1/records/new');
    expect(actionPath('discuss_with_vet', 'P1')).toBeNull();
  });
});
