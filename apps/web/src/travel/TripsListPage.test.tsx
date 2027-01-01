// [US-054] [FR-164] [FR-046] [NFR-022] trips list: tabs, cursor, empty, error.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { getI18n, initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { TripsListPage } from './TripsListPage.tsx';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const trip = (id: string, name: string, overall = 'pass') => ({
  tripId: id,
  name,
  petIds: [],
  origin: 'FR',
  destination: 'IE',
  entryDate: '2027-03-10',
  entryTime: null,
  entryZone: 'Europe/Dublin',
  entryAt: '2027-03-10T00:00:00Z',
  returnDate: null,
  latest: { evaluatedAt: '2026-12-01T10:00:00Z', overall, rulesVersion: 'v1', stale: false },
  version: 1,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={getI18n()}>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TripsListPage />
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

describe('[US-054] [FR-164] TripsListPage', () => {
  it('lists trips with a status word and loads the next cursor page', async () => {
    api.apiRequest
      .mockResolvedValueOnce({ items: [trip('T1', 'Dublin')], nextCursor: 'c2' })
      .mockResolvedValueOnce({ items: [trip('T2', 'Cork', 'action_needed')], nextCursor: null });
    const { container } = renderPage();
    expect(await screen.findByRole('link', { name: 'Dublin' })).toBeTruthy();
    expect(screen.getByText('Appears ready')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: 'Cork' })).toBeTruthy();
    expect(screen.getByText('Action needed')).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  }, 20_000);

  it('shows the empty state and the past tab', async () => {
    api.apiRequest.mockResolvedValue({ items: [], nextCursor: null });
    renderPage();
    expect(await screen.findByText(/No trip yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Past trips' }));
    expect(await screen.findByText('No past trip.')).toBeTruthy();
    expect(String(api.apiRequest.mock.calls.at(-1)?.[0])).toContain('scope=past');
  });

  it('shows an error with a retry', async () => {
    api.apiRequest.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    expect(await screen.findByText('Your trips could not be loaded.')).toBeTruthy();
    api.apiRequest.mockResolvedValueOnce({ items: [], nextCursor: null });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(screen.getByText(/No trip yet/)).toBeTruthy();
    });
  });
});
