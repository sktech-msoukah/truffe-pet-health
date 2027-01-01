// [US-056] [FR-171] [FR-172] [NFR-022] reminders dialog and trip section.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { type ReactElement } from 'react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { getI18n, initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { TripRemindersSection } from './TripRemindersSection.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ'.slice(0, 26);
const ids = ['0123456789ABCDEF', '123456789ABCDEFG', '23456789ABCDEFGH'];
const proposal = (i: number, created = false) => ({
  proposalId: ids[i]!,
  kind: (['ech_window_opens', 'vaccinate_by', 'passport_before'] as const)[i]!,
  petId: PET,
  title: 't',
  dueDate: '2026-12-15',
  dueTime: i === 0 ? '10:00' : null,
  leadDays: [1],
  created,
});

function wrap(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={getI18n()}>
      <QueryClientProvider client={client}>
        <MemoryRouter>{ui}</MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}
beforeAll(async () => {
  await initI18n({ lng: 'en' });
  await loadTravelI18n();
});
beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('[US-056] [FR-172] TripRemindersSection', () => {
  const base = {
    tripId: 'T1',
    deadlineProposals: [proposal(0)],
    reminders: [],
    pets: [{ petId: PET, name: 'Rex', species: 'dog' as const, status: 'active' as const }],
  };
  const view = (matchesEntry: boolean) => ({
    ...base,
    defaultReminder: { seriesId: 'S1', petId: PET, matchesEntry, deleted: false },
  });

  it('[FR-172] shows the default reminder and an edit link, no hint when it matches', () => {
    wrap(<TripRemindersSection plan={view(true)} destination="Ireland" leadsLabel="7 days" />);
    expect(screen.getByText('Default reminder: 7 days before entry.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit the reminder' }).getAttribute('href')).toBe(
      '/app/reminders/S1/edit',
    );
    expect(screen.queryByText(/The trip moved/)).toBeNull();
  });

  it('[FR-172] shows the "trip moved" hint when it no longer matches the entry', () => {
    wrap(<TripRemindersSection plan={view(false)} destination="Ireland" leadsLabel="7 days" />);
    expect(screen.getByText(/The trip moved/)).toBeTruthy();
  });

  it('[FR-172] no default reminder: "none" and the dialog opens on demand', async () => {
    wrap(<TripRemindersSection plan={base} destination="Ireland" leadsLabel="" />);
    expect(screen.getByText('No trip reminder.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create reminders for the deadlines' }));
    expect(await screen.findByRole('dialog', { name: 'Create reminders' })).toBeTruthy();
  });

  it('[FR-172] lists the deadline reminders that no longer match the checklist', () => {
    const ref = (seriesId: string, matchesChecklist: boolean) => ({
      seriesId,
      petId: PET,
      kind: 'trip_deadline' as const,
      dueDate: '2026-12-15',
      matchesChecklist,
    });
    wrap(
      <TripRemindersSection
        plan={{ ...view(true), reminders: [ref('S2', false), ref('S3', true)] }}
        destination="Ireland"
        leadsLabel="7 days"
      />,
    );
    expect(screen.getByText('Reminders to review')).toBeTruthy();
    expect(
      screen.getAllByText(/Rex: the reminder of .* no longer matches the checklist/),
    ).toHaveLength(1);
    expect(
      screen.getByRole('link', { name: 'Edit the reminder of Rex' }).getAttribute('href'),
    ).toBe('/app/reminders/S2/edit');
  });

  it('[FR-172] no outdated list when every deadline reminder matches', () => {
    wrap(<TripRemindersSection plan={view(true)} destination="Ireland" leadsLabel="7 days" />);
    expect(screen.queryByText('Reminders to review')).toBeNull();
  });

  it('[NFR-022] has no axe violations', async () => {
    const { container } = wrap(
      <TripRemindersSection plan={view(false)} destination="Ireland" leadsLabel="7 days" />,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
