// [US-054] [FR-164] [NFR-034] trip detail: re-evaluation on open, past read-only, archived pet label, delete, 409.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '../api/client.ts';
import { getI18n, initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { TripDetailPage } from './TripDetailPage.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));
vi.mock('./TripChecklist.tsx', () => ({
  TripChecklist: ({ petNames }: { petNames?: Record<string, string> }) => (
    <div data-testid="checklist">{Object.values(petNames ?? {}).join('|')}</div>
  ),
}));
vi.mock('./TripHistory.tsx', () => ({ TripHistory: () => <div data-testid="history" /> }));
vi.mock('./TripRemindersSection.tsx', () => ({
  TripRemindersSection: () => <div data-testid="reminders" />,
}));

const view = (over: Record<string, unknown> = {}) => ({
  tripId: 'T1',
  name: 'Dublin',
  petIds: ['P1'],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2027-03-10',
  entryTime: null,
  entryZone: 'Europe/Dublin',
  entryAt: '2027-03-10T00:00:00Z',
  returnDate: null,
  latest: {
    evaluatedAt: '2026-12-01T10:00:00Z',
    overall: 'pass',
    rulesVersion: 'v1',
    stale: false,
  },
  version: 3,
  result: {},
  deadlineProposals: [],
  reminders: [],
  pets: [{ petId: 'P1', name: 'Rex', species: 'dog', status: 'active' }],
  ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={getI18n()}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/app/trips/T1']}>
          <Routes>
            <Route path="/app/trips/:tripId" element={<TripDetailPage />} />
            <Route path="/app/trips" element={<p>LIST</p>} />
          </Routes>
        </MemoryRouter>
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

describe('[US-054] [FR-164] TripDetailPage', () => {
  it('shows the trip, the archived pet label and the edit and delete actions', async () => {
    api.apiRequest.mockResolvedValue(
      view({ pets: [{ petId: 'P1', name: 'Rex', species: 'dog', status: 'archived' }] }),
    );
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Trip to Ireland' })).toBeInTheDocument();
    expect(screen.getByTestId('checklist').textContent).toBe('Rex (Archived pet)');
    expect(screen.getByText('Includes an archived pet.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit the trip' })).toHaveAttribute(
      'href',
      '/app/trips/new',
    );
    expect(screen.getByTestId('reminders')).toBeInTheDocument();
    expect(screen.getByTestId('history')).toBeInTheDocument();
  });

  it('[CL-15] a past trip is read-only', async () => {
    api.apiRequest.mockResolvedValue(view({ past: true }));
    renderPage();
    expect(await screen.findByText(/This trip is over/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit the trip' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete the trip' })).toBeNull();
    expect(screen.queryByTestId('reminders')).toBeNull();
  });

  it('[CL-19] delete asks for confirmation, sends If-Match and returns to the list', async () => {
    api.apiRequest.mockResolvedValueOnce(view());
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the trip' }));
    expect(api.apiRequest).toHaveBeenCalledTimes(1);
    api.apiRequest.mockResolvedValue(undefined);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('LIST')).toBeInTheDocument();
    const call = api.apiRequest.mock.calls.find(
      (c) => (c[1] as { method?: string })?.method === 'DELETE',
    );
    expect((call?.[1] as { headers: Record<string, string> }).headers['if-match']).toBe('"v3"');
  });

  it('[NFR-034] [CL-19] a 409 on delete opens the conflict dialog and deletes nothing', async () => {
    api.apiRequest.mockResolvedValueOnce(view());
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the trip' }));
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({
        status: 409,
        code: 'VERSION_CONFLICT',
        messageKey: 'conflict',
        details: { current: view({ version: 4 }) },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/changed elsewhere/)).toBeInTheDocument();
    expect(screen.queryByText('LIST')).toBeNull();
  });

  it('shows not found and error states', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'nf' }),
    );
    renderPage();
    expect(await screen.findByText('This trip does not exist.')).toBeInTheDocument();
  });

  it('shows a load error with retry', async () => {
    api.apiRequest.mockRejectedValueOnce(new Error('x'));
    renderPage();
    expect(await screen.findByText('This trip could not be loaded.')).toBeInTheDocument();
    api.apiRequest.mockResolvedValueOnce(view());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(screen.getByTestId('checklist')).toBeInTheDocument();
    });
  });
});
