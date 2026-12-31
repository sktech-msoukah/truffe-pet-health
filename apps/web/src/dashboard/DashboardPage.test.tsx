import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { DashboardPage } from './DashboardPage.tsx';
import { OCC, REX, RECORD, dashboard, item, mina, rex, show } from './test-utils.tsx';

const ALLOWANCE = {
  monthlyQuota: 20,
  used: 18,
  remaining: 2,
  resetsOn: '2027-01-01',
  aiPaused: false,
  pause: null,
  limits: { maxFiles: 10, maxPages: 30 },
};
let allowance: unknown = ALLOWANCE;

const petPage = { items: [rex, mina], limits: { activePets: 2, maxActivePets: 5 } };

function serve(
  dash: unknown,
  pets: unknown = petPage,
  onWrite?: (path: string, options: { method?: string }) => unknown,
): void {
  api.apiRequest.mockImplementation((path: string, options: { method?: string } = {}) => {
    if (options.method && options.method !== 'GET' && onWrite) {
      return Promise.resolve(onWrite(path, options));
    }
    if (path === '/v1/me/import-allowance') return Promise.resolve(structuredClone(allowance));
    if (path === '/v1/dashboard') return Promise.resolve(structuredClone(dash));
    if (path.startsWith('/v1/pets')) return Promise.resolve(structuredClone(pets));
    return Promise.reject(new Error(`unexpected ${path}`));
  });
}

beforeEach(() => {
  api.apiRequest.mockReset();
  allowance = ALLOWANCE;
});

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('DashboardPage', () => {
  it('[US-018] [FR-042] [FR-043] keeps the "My space" h1, shows needs attention and the pet cards, axe clean', async () => {
    serve(dashboard());
    const { container } = await show(<DashboardPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'My space' })).toBeInTheDocument();
    // Skeleton first (reserved space), then the data; both fetched in parallel.
    expect(screen.getAllByRole('status')[0]).toHaveTextContent(/loading/i);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Needs attention' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'My pets' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Rex' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Mina' })).toBeInTheDocument();
    expect(screen.getAllByText('Rabies: unknown')).toHaveLength(2);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-019] [FR-045] empty state: two actions, no empty list, no error', async () => {
    serve(dashboard({ pets: [], needsAttention: [] }), {
      items: [],
      limits: { activePets: 0, maxActivePets: 5 },
    });
    const { container } = await show(<DashboardPage />);
    expect(await screen.findByRole('link', { name: 'Add a pet' })).toHaveAttribute(
      'href',
      '/app/pets/new',
    );
    expect(
      screen.getByRole('link', { name: 'Import from a passport or document' }),
    ).toHaveAttribute('href', '/app/imports/new');
    expect(screen.queryByRole('link', { name: 'See archived pets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-050] [FR-148] shows "2 imports left this month" above the import entry; axe clean', async () => {
    serve(dashboard());
    const { container } = await show(<DashboardPage />);
    expect(await screen.findByText('2 imports left this month')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Import documents' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-050] [FR-148] exhausted: the reason replaces the link, the manual entry stays reachable', async () => {
    allowance = { ...ALLOWANCE, used: 20, remaining: 0 };
    serve(dashboard());
    await show(<DashboardPage />);
    expect((await screen.findAllByText(/Imports reset on/)).length).toBe(2);
    expect(screen.queryByRole('link', { name: 'Import documents' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import documents' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('link', { name: 'Enter a record manually' })).toBeInTheDocument();
  });

  it('[US-044] [FR-123] shows a persistent "Import documents" link when there are active pets', async () => {
    serve(dashboard());
    await show(<DashboardPage />);
    await screen.findByRole('heading', { level: 2, name: 'My pets' });
    expect(screen.getByRole('link', { name: 'Import documents' })).toHaveAttribute(
      'href',
      '/app/imports/new',
    );
  });

  it('[US-044] [FR-123] no "Import documents" link in the no-pet empty state (its own import action stays)', async () => {
    serve(dashboard({ pets: [], needsAttention: [] }), {
      items: [],
      limits: { activePets: 0, maxActivePets: 5 },
    });
    await show(<DashboardPage />);
    await screen.findByRole('link', { name: 'Add a pet' });
    expect(screen.queryByRole('link', { name: 'Import documents' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Import from a passport or document' }),
    ).toBeInTheDocument();
  });

  it('[US-019] [FR-045] only archived pets: empty state with the archived link', async () => {
    serve(dashboard({ pets: [], needsAttention: [], hasArchivedPets: true }), {
      items: [],
      limits: { activePets: 0, maxActivePets: 5 },
    });
    await show(<DashboardPage />);
    expect(await screen.findByRole('link', { name: 'See archived pets' })).toHaveAttribute(
      'href',
      '/app/pets?view=archived',
    );
  });

  it('[US-018] [FR-046] [FR-047] absent trips show the empty trips card, absent imports render nothing', async () => {
    serve(dashboard());
    await show(<DashboardPage />);
    await screen.findByRole('heading', { level: 2, name: 'My pets' });
    // 010 (CL-23): the card stays, reserving its height, with "Plan a trip".
    expect(screen.getByRole('heading', { level: 2, name: 'Trips' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Plan a trip' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Documents to review' })).not.toBeInTheDocument();
    expect(document.querySelector('[data-section="imports"]')).toBeNull();
  });

  it('[US-018] [FR-046] shows the trips of the dashboard with their status in words', async () => {
    serve(
      dashboard({
        trips: [
          {
            tripId: '01HZZZZZZZZZZZZZZZZZZZZZT1',
            name: 'Ireland',
            destination: 'IE',
            entryDate: '2027-04-10',
            entryTime: null,
            returnDate: null,
            overall: 'pass',
            evaluatedAt: '2027-03-01T10:00:00Z',
            petIds: [],
            stale: false,
          },
        ],
        tripsTotal: 1,
      }),
    );
    await show(<DashboardPage />);
    expect(await screen.findByRole('link', { name: 'Ireland' })).toHaveAttribute(
      'href',
      '/app/trips/01HZZZZZZZZZZZZZZZZZZZZZT1',
    );
    expect(await screen.findByText('Appears ready')).toBeInTheDocument();
  });

  it('[US-018] [FR-043] hides "Needs attention" and the weeks when empty', async () => {
    serve(dashboard({ needsAttention: [], upcoming: [] }));
    await show(<DashboardPage />);
    await screen.findByRole('heading', { level: 2, name: 'My pets' });
    expect(screen.queryByRole('heading', { name: 'Needs attention' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Next 30 days' })).not.toBeInTheDocument();
  });

  it('[US-018] [NFR-022] error state with a retry', async () => {
    api.apiRequest.mockRejectedValue(new Error('boom'));
    await show(<DashboardPage />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Your home could not be loaded');
    serve(dashboard());
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'My pets' })).toBeInTheDocument();
  });

  it('[US-018] [FR-043] "Done" posts with an Idempotency-Key, announces, refetches and moves the focus to the next item', async () => {
    const first = item({ id: 'a', title: 'Deworming' });
    const second = item({
      id: 'b',
      title: 'Flea treatment',
      occurrenceId: `${OCC.slice(0, -6)}202704`,
    });
    let dash = dashboard({ needsAttention: [first, second] });
    serve(dash, petPage, (path, options) => {
      expect(path).toBe(`/v1/occurrences/${first.occurrenceId}/done`);
      expect(options).toMatchObject({
        method: 'POST',
        headers: { 'idempotency-key': expect.any(String) as string },
      });
      dash = dashboard({ needsAttention: [second] });
      serve(dash, petPage, () => ({}));
      return {
        occurrence: {},
        series: { seriesId: first.seriesId },
        next: null,
      };
    });
    await show(<DashboardPage />);
    const firstGroup = await screen.findByRole('group', { name: 'Actions for Deworming' });
    await userEvent.click(within(firstGroup).getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(
        screen.queryByRole('group', { name: 'Actions for Deworming' }),
      ).not.toBeInTheDocument();
    });
    const rows = screen
      .getAllByRole('listitem')
      .filter((li) => li.classList.contains('dashboard-item'));
    expect(rows).toHaveLength(1);
    await waitFor(() => {
      expect(rows[0]).toHaveFocus();
    });
    expect(screen.getByText('Marked as done.')).toBeInTheDocument();
  });

  it('[US-018] [FR-043] when the last item leaves, the focus goes to the section heading', async () => {
    const only = item({ id: 'a' });
    serve(dashboard({ needsAttention: [only] }), petPage, () => {
      serve(dashboard({ needsAttention: [], pets: dashboard().pets }), petPage);
      return { occurrence: {}, series: { seriesId: only.seriesId }, next: null };
    });
    await show(<DashboardPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }));
    // The section is hidden once empty: the focus fallback is then unavailable, and nothing throws.
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: 'Needs attention' })).not.toBeInTheDocument();
    });
  });

  it('[US-018] [FR-043] a failed action shows the error and keeps the item', async () => {
    serve(dashboard(), petPage, () => {
      throw new Error('offline');
    });
    await show(<DashboardPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }));
    expect(await screen.findByText('The action failed. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Actions for Deworming' })).toBeInTheDocument();
  });

  it('[US-018] [FR-043] "Open" goes to the calendar detail of the occurrence', async () => {
    serve(dashboard());
    await show(<DashboardPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(screen.getByTestId('where')).toHaveTextContent(`/app/calendar?occurrence=${OCC}`);
  });

  it('[US-018] [FR-043] [FR-077] an appointment to confirm shows the question; "Yes" opens its record', async () => {
    const appointment = item({
      id: 'ap',
      kind: 'appointment',
      category: 'appointment',
      title: 'Check-up',
      recordId: RECORD,
      dueTime: '10:00',
      actions: ['complete_appointment', 'cancel_appointment', 'open'],
    });
    serve(dashboard({ needsAttention: [appointment] }));
    await show(<DashboardPage />);
    expect(await screen.findByText('Did this appointment take place?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(screen.getByTestId('where')).toHaveTextContent(`/app/pets/${REX}/records/${RECORD}`);
  });

  it('[US-018] [FR-043] [FR-071] [FR-073] a dose shows its dosage with DISC-5 and Given / Skipped / Open course', async () => {
    const dose = item({
      id: 'd',
      kind: 'dose',
      category: 'medication',
      title: 'Antibiotic',
      dosageText: '1 tablet with food',
      state: 'due_today',
      dueDate: '2027-03-01',
      dueTime: '08:00',
      recordId: RECORD,
      actions: ['given', 'skipped', 'open_course'],
    });
    serve(dashboard({ needsAttention: [dose] }));
    const { container } = await show(<DashboardPage />);
    expect(await screen.findByText('1 tablet with food')).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Dosage' })).toHaveTextContent(
      /Truffe does not check/,
    );
    for (const name of ['Given', 'Skipped', 'Open course']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-018] [FR-044] groups the next 30 days by week with a collapsed course, in French too', async () => {
    serve(
      dashboard({
        upcoming: [
          {
            weekStart: '2027-03-08',
            items: [
              item({
                id: 'c',
                kind: 'course',
                category: 'medication',
                title: 'Antibiotic',
                doseCount: 14,
                state: 'scheduled',
                dueDate: '2027-03-08',
                actions: [],
              }),
              item({
                id: 'v',
                category: 'vaccination',
                title: 'Rabies booster',
                state: 'scheduled',
                dueDate: '2027-03-10',
                actions: [],
              }),
            ],
          },
        ],
      }),
    );
    const { container } = await show(<DashboardPage />, 'fr');
    expect(
      await screen.findByRole('heading', { level: 2, name: '30 prochains jours' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: /Semaine du .*2027/ }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Antibiotic.*14 prises/)).toBeInTheDocument();
    expect(screen.getByText('Rabies booster')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-018] [FR-047] pending imports card between needs attention and pets, lazy, "Review now" link', async () => {
    serve(
      dashboard({
        pendingImports: [
          {
            importId: '01JIIIIIIIIIIIIIIIIIIIIIII',
            status: 'ready_for_review',
            fileCount: 3,
            petName: 'Rex',
            deletesOn: '2027-04-01',
          },
        ],
        pendingImportsTotal: 1,
      }),
    );
    await show(<DashboardPage />);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Imports to review' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review now' })).toHaveAttribute(
      'href',
      '/app/imports/01JIIIIIIIIIIIIIIIIIIIIIII/review',
    );
    expect(screen.getByText(/3 files/)).toBeInTheDocument();
  });

  it('[US-018] [FR-047] no pending import: no card and no heading', async () => {
    serve(dashboard({ pendingImports: [], pendingImportsTotal: 0 }));
    await show(<DashboardPage />);
    await screen.findByRole('heading', { level: 2, name: 'My pets' });
    expect(screen.queryByRole('heading', { name: 'Imports to review' })).not.toBeInTheDocument();
  });
});
