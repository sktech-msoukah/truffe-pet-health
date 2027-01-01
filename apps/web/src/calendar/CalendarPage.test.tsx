import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { item } from './fixtures.ts';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
vi.mock('./panels.tsx', () => ({
  DetailPanel: ({ occurrenceId, onClose }: { occurrenceId: string; onClose: () => void }) => (
    <div role="dialog" aria-label="detail">
      {occurrenceId}
      <button type="button" onClick={onClose}>
        close detail
      </button>
    </div>
  ),
  QuickAddDialog: ({ date, onClose }: { date?: string; onClose: () => void }) => (
    <div role="dialog" aria-label="quick add">
      quick add {date ?? 'no date'}
      <button type="button" onClick={onClose}>
        close add
      </button>
    </div>
  ),
}));

import { CalendarPage } from './CalendarPage.tsx';

const PETS = [
  { petId: 'p1', name: 'Rex', colour: 0 },
  { petId: 'p2', name: 'Mia', colour: 1 },
];

function calendar(items: unknown[] = [item()], extra: Record<string, unknown> = {}) {
  return {
    from: '2026-11-30',
    to: '2027-01-10',
    today: '2026-12-24',
    timeZone: 'Europe/Paris',
    items,
    pets: PETS,
    truncated: false,
    ...extra,
  };
}

let filter = { petIds: [] as string[], categories: [] as string[], updatedAt: null };

function route(items: unknown[] = [item()], extra: Record<string, unknown> = {}) {
  api.apiRequest.mockImplementation(
    (path: string, options?: { method?: string; body?: unknown }) => {
      if (path.startsWith('/v1/calendar/filter')) {
        if (options?.method === 'PUT') {
          filter = { ...(options.body as typeof filter), updatedAt: null };
        }
        return Promise.resolve(filter);
      }
      if (path.startsWith('/v1/calendar?')) return Promise.resolve(calendar(items, extra));
      return Promise.reject(new Error(`unexpected ${path}`));
    },
  );
}

function Where() {
  const { search } = useLocation();
  return <output data-testid="where">{search}</output>;
}

function setWide(wide: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: wide,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as typeof window.matchMedia;
}

async function show(url = '/app/calendar', lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <CalendarPage />
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const queryOf = (): string[] =>
  api.apiRequest.mock.calls.map((c) => c[0] as string).filter((p) => p.startsWith('/v1/calendar?'));

beforeEach(() => {
  api.apiRequest.mockReset();
  filter = { petIds: [], categories: [], updatedAt: null };
  setWide(true);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('CalendarPage', () => {
  it('[US-031] [FR-083] opens on the month grid on a wide screen and on the agenda on a narrow one', async () => {
    route();
    await show('/app/calendar?date=2026-12-24');
    expect(await screen.findByRole('grid', { name: /December 2026/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Month' })).toBeChecked();
  });

  it('[US-031] [FR-083] default view is the agenda below 48rem', async () => {
    setWide(false);
    route();
    await show('/app/calendar?date=2026-12-24');
    expect(
      await screen.findByRole('heading', { level: 2, name: /24 Dec 2026/ }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('grid')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Agenda' })).toBeChecked();
  });

  it('[FR-089] keeps view and date in the URL, and navigates previous, next, today and jump', async () => {
    const user = userEvent.setup();
    route();
    await show('/app/calendar?view=week&date=2026-12-24');
    expect(await screen.findByRole('grid')).toHaveAccessibleName(/21 Dec 2026 – 27 Dec 2026/);
    await user.click(screen.getByRole('button', { name: 'Next period' }));
    expect(screen.getByTestId('where')).toHaveTextContent('view=week&date=2026-12-31');
    await user.click(screen.getByRole('button', { name: 'Previous period' }));
    await user.click(screen.getByRole('button', { name: 'Previous period' }));
    expect(screen.getByTestId('where')).toHaveTextContent('date=2026-12-17');
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(screen.getByTestId('where')).toHaveTextContent('date=2026-12-24');
    const jump = screen.getByLabelText('Date to show');
    await user.clear(jump);
    await user.type(jump, '2027-03-10');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByTestId('where')).toHaveTextContent('date=2027-03-10');
    await user.click(screen.getByRole('radio', { name: 'Agenda' }));
    expect(screen.getByTestId('where')).toHaveTextContent('view=agenda');
    expect(queryOf().some((p) => p.includes('from=2027-03-10&to=2027-04-08'))).toBe(true);
  });

  it('[FR-084] shows the items with pet, category and state, with a fixed 6-week month grid', async () => {
    route([
      item(),
      item({
        id: 'o2',
        occurrenceId: 'o2',
        title: 'Pill',
        petName: 'Mia',
        category: 'medication',
        petColour: 1,
      }),
    ]);
    await show('/app/calendar?view=month&date=2026-12-24');
    expect(
      await screen.findByRole('button', { name: /Rabies booster, Rex, Vaccination, Scheduled/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pill, Mia, Medication/ })).toBeInTheDocument();
    expect(screen.getAllByRole('gridcell')).toHaveLength(42);
    expect(queryOf()[0]).toContain('from=2026-11-30&to=2027-01-10');
  });

  it('[US-031] [FR-084] PageDown on the 1st shows the next month even when its 1st is a trailing day', async () => {
    route([]);
    await show('/app/calendar?view=month&date=2027-01-01');
    await screen.findByRole('grid', { name: /January 2027/i });
    const first = document.querySelector<HTMLElement>('[role="gridcell"][data-date="2027-01-01"]');
    expect(first).not.toBeNull();
    act(() => first!.focus());
    await userEvent.setup().keyboard('{PageDown}');
    expect(await screen.findByRole('grid', { name: /February 2027/i })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('date=2027-02-01');
  });

  it('[FR-085] applies the saved filter to the query and saves a change with PUT /v1/calendar/filter', async () => {
    const user = userEvent.setup();
    filter = { petIds: ['p2'], categories: ['travel'], updatedAt: null };
    route();
    await show('/app/calendar?view=month&date=2026-12-24');
    await waitFor(() => {
      expect(
        queryOf().some((p) => p.includes('petIds=p2') && p.includes('categories=travel')),
      ).toBe(true);
    });
    await user.click(screen.getByText('Filters'));
    await user.click(await screen.findByRole('checkbox', { name: /Rex/ }));
    await waitFor(() => {
      expect(api.apiRequest).toHaveBeenCalledWith(
        '/v1/calendar/filter',
        expect.objectContaining({ method: 'PUT', body: { petIds: [], categories: ['travel'] } }),
      );
    });
  });

  it('[FR-085] keeps the filter applied and warns when the save fails', async () => {
    const user = userEvent.setup();
    route();
    const base = api.apiRequest.getMockImplementation() as (
      p: string,
      o?: unknown,
    ) => Promise<unknown>;
    api.apiRequest.mockImplementation((path: string, options?: { method?: string }) =>
      options?.method === 'PUT' ? Promise.reject(new Error('boom')) : base(path, options),
    );
    await show('/app/calendar?view=month&date=2026-12-24');
    await screen.findByRole('grid');
    await user.click(screen.getByText('Filters'));
    await user.click(await screen.findByRole('checkbox', { name: /Rex/ }));
    expect(await screen.findByText(/could not be saved/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /Rex/ })).not.toBeChecked();
  });

  it('[US-031] shows the empty state with an Add action, and the filtered wording', async () => {
    const user = userEvent.setup();
    route([]);
    await show('/app/calendar?view=month&date=2026-12-24');
    expect(await screen.findByText('Nothing planned')).toBeInTheDocument();
    const adds = screen.getAllByRole('button', { name: 'Add a reminder' });
    expect(adds).toHaveLength(2);
    await user.click(adds[1]!);
    expect(screen.getByRole('dialog', { name: 'quick add' })).toHaveTextContent('no date');
  });

  it('[NFR-002] shows loading then error with retry, never a blank screen', async () => {
    const user = userEvent.setup();
    api.apiRequest.mockImplementation((path: string) =>
      path.startsWith('/v1/calendar/filter')
        ? Promise.resolve(filter)
        : Promise.reject(new Error('down')),
    );
    await show('/app/calendar?view=month&date=2026-12-24');
    expect(screen.getByText('Loading the calendar…')).toBeInTheDocument();
    expect(screen.getAllByRole('gridcell')).toHaveLength(42);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    route();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: /Rabies booster/ })).toBeInTheDocument();
  });

  it('[US-032] opens the detail panel through ?occurrence= and restores focus on close', async () => {
    const user = userEvent.setup();
    route();
    await show('/app/calendar?view=month&date=2026-12-24');
    const button = await screen.findByRole('button', { name: /Rabies booster/ });
    await user.click(button);
    expect(screen.getByTestId('where')).toHaveTextContent('occurrence=o1');
    expect(await screen.findByRole('dialog', { name: 'detail' })).toHaveTextContent('o1');
    await user.click(screen.getByRole('button', { name: 'close detail' }));
    expect(screen.getByTestId('where')).not.toHaveTextContent('occurrence');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Rabies booster/ })).toHaveFocus();
    });
  });

  it('[US-033] announces a reminder created or saved by the form page', async () => {
    route([]);
    const i18n = await initI18n({ lng: 'en' });
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter
            initialEntries={[
              {
                pathname: '/app/calendar',
                search: '?view=month&date=2026-12-24',
                state: { reminderForm: 'created' },
              },
            ]}
          >
            <CalendarPage />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    expect(screen.getByText('Reminder created.')).toHaveAttribute('aria-live', 'polite');
    await screen.findByRole('grid');
  });

  it('[US-033] opens quick add from a day cell with its date', async () => {
    const user = userEvent.setup();
    route([]);
    await show('/app/calendar?view=month&date=2026-12-24');
    await screen.findByRole('grid');
    await user.click(screen.getByRole('gridcell', { description: /25 Dec 2026/ }));
    expect(await screen.findByRole('dialog', { name: 'quick add' })).toHaveTextContent(
      '2026-12-25',
    );
    const dialog = screen.getByRole('dialog', { name: 'quick add' });
    await user.click(within(dialog).getByRole('button', { name: 'close add' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('[NFR-022] [NFR-024] is axe clean in month, week and agenda, in English and French', async () => {
    route([
      item(),
      item({ id: 'o2', occurrenceId: 'o2', state: 'overdue', dueDate: '2026-12-22' }),
    ]);
    for (const [view, lng] of [
      ['month', 'en'],
      ['week', 'fr'],
      ['agenda', 'en'],
    ] as const) {
      const { container, unmount } = await show(`/app/calendar?view=${view}&date=2026-12-24`, lng);
      await screen.findAllByRole('button', { name: /Rabies booster/ });
      expect(await axe(container)).toHaveNoViolations();
      unmount();
    }
  });
});

describe('CalendarPage trip layer [FR-172] (CL-22)', () => {
  const trip = {
    tripId: '01HZZZZZZZZZZZZZZZZZZZZZT1',
    name: 'Ireland',
    destination: 'IE',
    entryDate: '2026-12-26',
    entryTime: null,
    returnDate: '2027-01-02',
    overall: 'action_needed',
    petIds: ['p1'],
  };

  it('[FR-172] shows the trip with its readiness in words and a link to the checklist, even with no reminder', async () => {
    route([], { trips: [trip] });
    await show('/app/calendar?date=2026-12-24');
    expect(
      await screen.findByText('Action needed', undefined, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the checklist' })).toHaveAttribute(
      'href',
      `/app/trips/${trip.tripId}`,
    );
    expect(screen.queryByText(/nothing/i)).toBeNull();
  });

  it('[FR-172] treats an absent trips field as empty', async () => {
    route();
    await show('/app/calendar?date=2026-12-24');
    await screen.findByRole('grid');
    expect(screen.queryByRole('link', { name: 'Open the checklist' })).toBeNull();
  });
});
