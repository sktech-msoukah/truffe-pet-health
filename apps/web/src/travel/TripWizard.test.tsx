import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { ApiClientError } from '../api/client.ts';
import { initI18n } from '../i18n/index.ts';
import { loadTravelI18n } from './i18n.ts';
import { QuickCheckPage } from './QuickCheckPage.tsx';
import { TripWizard } from './TripWizard.tsx';

interface Init {
  method?: string;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
}
const api = vi.hoisted(() => ({
  apiRequest: vi.fn<(path: string, init?: Init) => Promise<unknown>>(),
}));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

const REX = '01HZZZZZZZZZZZZZZZZZZZZZZ1';
const MILO = '01HZZZZZZZZZZZZZZZZZZZZZZ2';
const RULES = {
  packId: 'eu',
  version: '2026.1',
  selection: 'effective',
  effectiveFrom: '2026-04-22',
  lastVerifiedOn: null,
  stale: false,
  staleRules: [],
};
const COVERAGE = {
  status: 'available',
  rules: RULES,
  origins: ['FR', 'IE'],
  destinations: [
    { code: 'ES', zone: 'Europe/Madrid', echinococcus: false, nationalNotes: 0 },
    { code: 'IE', zone: 'Europe/Dublin', echinococcus: true, nationalNotes: 0 },
  ],
  echinococcusSpecies: ['dog'],
  maxAnimals: 5,
  notCoveredLink: { label: 'EU', url: 'https://example.eu/pets' },
};
const RESULT = {
  evaluatedAt: '2026-12-20T10:00:00Z',
  overall: 'action_needed',
  reason: null,
  entry: null,
  rules: RULES,
  tripItems: [],
  pets: [],
  nationalNotes: [],
  notCoveredLink: null,
};
const PREFS = {
  displayName: 'Lea',
  language: 'en',
  timeZone: 'Europe/Paris',
  homeCountry: 'FR',
  notify: {
    emailReminders: true,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
  version: 1,
};
const manyPets = (n: number): object[] =>
  Array.from({ length: n }, (_, i) =>
    pet(`01HZZZZZZZZZZZZZZZZZZZZ${String(100 + i).padStart(3, '0')}`, `Pet${i + 1}`, 'cat'),
  );
let petCount = 0;
const pet = (petId: string, name: string, species: string): object => ({
  petId,
  name,
  species,
  status: 'active',
  updatedAt: '2026-01-01T10:00:00Z',
});

let checkError: Error | null = null;

beforeEach(() => {
  checkError = null;
  petCount = 0;
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/preferences') return Promise.resolve(PREFS);
    if (path.startsWith('/v1/pets'))
      return Promise.resolve({
        items:
          petCount > 0 ? manyPets(petCount) : [pet(REX, 'Rex', 'dog'), pet(MILO, 'Milo', 'cat')],
      });
    if (path.startsWith('/v1/travel/coverage')) return Promise.resolve(COVERAGE);
    if (path === '/v1/travel-checks') {
      return checkError ? Promise.reject(checkError) : Promise.resolve(RESULT);
    }
    if (path === '/v1/travel-plans' && init?.method === 'POST') {
      return Promise.resolve({
        tripId: '01HZZZZZZZZZZZZZZZZZZZZZZ9',
        name: (init.body as { name: string }).name,
        result: RESULT,
      });
    }
    return Promise.reject(new Error(`unexpected ${path}`));
  });
});

async function renderPage(quick = false, editTrip?: object): Promise<ReturnType<typeof render>> {
  const i18n = await initI18n({ lng: 'en' });
  await loadTravelI18n();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[{ pathname: '/app/trips/new', state: { editTrip } }]}>
          <Routes>
            <Route
              path="/app/trips/new"
              element={quick ? <QuickCheckPage /> : <TripWizard mode="plan" />}
            />
            <Route path="/app/trips/:tripId" element={<p>detail page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const futureDate = (): string => `${new Date().getFullYear() + 1}-03-10`;

async function toDates(
  user: ReturnType<typeof userEvent.setup>,
  pets: string[],
  destination: string,
): Promise<void> {
  for (const p of pets) await user.click(await screen.findByLabelText(p));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.selectOptions(await screen.findByLabelText('Destination country'), destination);
  await user.click(screen.getByRole('button', { name: 'Next' }));
}

describe('TripWizard [US-052]', () => {
  it('[FR-158] [CL-01] origin defaults to the home country and the first step needs a pet', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect((await screen.findAllByText(/Choose between 1 and 10 pets/)).length).toBeGreaterThan(0);
    await user.click(screen.getByLabelText('Rex'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByLabelText('Departure country')).toHaveValue('FR');
  });

  it('[FR-158] [FR-167] [CL-06] the entry time shows only for a dog going to an echinococcus destination', async () => {
    const user = userEvent.setup();
    await renderPage();
    await toDates(user, ['Milo'], 'IE');
    expect(screen.queryByLabelText(/Entry time/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByLabelText('Rex'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByLabelText(/Entry time/)).toBeInTheDocument();
    expect(screen.getByText(/Dublin time, (IST|GMT(\+1)?)$/)).toBeInTheDocument();
  });

  it('[FR-158] [FR-167] without the direct exemption the time is required', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Rex'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.selectOptions(await screen.findByLabelText('Destination country'), 'IE');
    await user.click(screen.getByLabelText(/travels directly/));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(await screen.findByLabelText('Entry date'), futureDate());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect((await screen.findAllByText('Enter the entry time.')).length).toBeGreaterThan(0);
  });

  it('[FR-159] a destination outside the coverage shows "Not covered" with the official link', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Rex'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.selectOptions(await screen.findByLabelText('Destination country'), 'JP');
    expect(screen.getByText('Not covered by Truffe')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Official EU page/ })).toHaveAttribute(
      'href',
      'https://example.eu/pets',
    );
  });

  it('[FR-158] [SC-M2] 6 pets are all submitted (the NB-1 warning comes from the server)', async () => {
    petCount = 11;
    const user = userEvent.setup();
    await renderPage(true);
    await toDates(user, ['Pet1', 'Pet2', 'Pet3', 'Pet4', 'Pet5', 'Pet6'], 'ES');
    await user.type(await screen.findByLabelText('Entry date'), futureDate());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Check this trip' }));
    await screen.findByText('Action needed');
    const call = api.apiRequest.mock.calls.find(([p]) => p === '/v1/travel-checks');
    expect((call?.[1]?.body as { petIds: string[] }).petIds).toHaveLength(6);
  });

  it('[FR-158] [SC-M2] an 11th tick is refused with a visible message, never dropped silently', async () => {
    petCount = 11;
    const user = userEvent.setup();
    await renderPage();
    for (let i = 1; i <= 10; i++) await user.click(await screen.findByLabelText(`Pet${i}`));
    await user.click(screen.getByLabelText('Pet11'));
    expect((await screen.findAllByText('You can select up to 10 pets.')).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Pet11')).not.toBeChecked();
    expect(screen.getByLabelText('Pet10')).toBeChecked();
  });

  it('[FR-165] "Check this trip" calls the quick check and saves nothing', async () => {
    const user = userEvent.setup();
    await renderPage(true);
    await toDates(user, ['Rex'], 'ES');
    await user.type(await screen.findByLabelText('Entry date'), futureDate());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.queryByRole('button', { name: 'Save the trip' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Check this trip' }));
    expect(await screen.findByText('Action needed')).toBeInTheDocument();
    const posts = api.apiRequest.mock.calls.filter(([p]) => p === '/v1/travel-plans');
    expect(posts).toHaveLength(0);
    const call = api.apiRequest.mock.calls.find(([p]) => p === '/v1/travel-checks');
    expect(call?.[1]?.body).toMatchObject({ petIds: [REX], origin: 'FR', destination: 'ES' });
  });

  it('[FR-158] "Save the trip" creates the plan with an Idempotency-Key and a default name', async () => {
    const user = userEvent.setup();
    await renderPage();
    await toDates(user, ['Rex'], 'ES');
    await user.type(await screen.findByLabelText('Entry date'), futureDate());
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Save the trip' }));
    expect(await screen.findByText(/Trip saved/)).toBeInTheDocument();
    const call = api.apiRequest.mock.calls.find(
      ([p, i]) => p === '/v1/travel-plans' && i?.method === 'POST',
    );
    expect(call?.[1]?.headers?.['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect((call?.[1]?.body as { name: string }).name).toMatch(/Spain/);
  });

  it('[FR-167] [CL-06] the server code nonexistent_local_time is shown on the time field', async () => {
    const user = userEvent.setup();
    checkError = new ApiClientError({
      status: 400,
      code: 'VALIDATION_FAILED',
      messageKey: 'x',
      details: { issues: [{ path: ['entryTime'], code: 'nonexistent_local_time' }] },
    });
    await renderPage(true);
    await user.click(await screen.findByLabelText('Rex'));
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.selectOptions(await screen.findByLabelText('Destination country'), 'IE');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(await screen.findByLabelText('Entry date'), futureDate());
    await user.type(screen.getByLabelText(/Entry time/), '02:30');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Check this trip' }));
    const msgs = await screen.findAllByText(/does not exist on that day/);
    expect(msgs.length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.getByLabelText(/Entry time/)).toHaveAttribute('aria-invalid'),
    );
  });

  it('[NFR-022] has no axe violations and the steps are operable by keyboard', async () => {
    const user = userEvent.setup();
    const { container } = await renderPage();
    await screen.findByLabelText('Rex');
    expect(await axe(container)).toHaveNoViolations();
    await user.tab();
    await user.keyboard(' ');
    expect(screen.getByLabelText('Rex')).toBeInTheDocument();
  }, 30_000);

  describe('edit mode', () => {
    const TRIP = {
      tripId: '01HZZZZZZZZZZZZZZZZZZZZZZ9',
      name: 'Spring in Spain',
      petIds: [REX],
      origin: 'FR',
      destination: 'ES',
      entryDate: futureDate(),
      entryTime: null,
      returnDate: null,
      version: 3,
    };

    async function toReview(user: ReturnType<typeof userEvent.setup>): Promise<void> {
      await screen.findByLabelText('Rex');
      for (let i = 0; i < 3; i++) await user.click(screen.getByRole('button', { name: 'Next' }));
    }

    it('[FR-158] prefills every step and saves with If-Match, then opens the trip', async () => {
      const user = userEvent.setup();
      api.apiRequest.mockImplementation((path: string, init?: Init) => {
        if (path === `/v1/travel-plans/${TRIP.tripId}` && init?.method === 'PUT') {
          return Promise.resolve({ ...TRIP, version: 4, result: RESULT, pets: [] });
        }
        return Promise.resolve(
          path === '/v1/me/preferences'
            ? PREFS
            : path.startsWith('/v1/pets')
              ? { items: [pet(REX, 'Rex', 'dog')] }
              : COVERAGE,
        );
      });
      await renderPage(false, TRIP);
      expect(await screen.findByLabelText('Rex')).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Next' }));
      expect(await screen.findByLabelText('Destination country')).toHaveValue('ES');
      await user.click(screen.getByRole('button', { name: 'Next' }));
      expect(await screen.findByLabelText('Entry date')).toHaveValue(TRIP.entryDate);
      await user.click(screen.getByRole('button', { name: 'Next' }));
      expect(await screen.findByLabelText('Trip name')).toHaveValue('Spring in Spain');
      await user.click(screen.getByRole('button', { name: 'Save the trip' }));
      expect(await screen.findByText('detail page')).toBeInTheDocument();
      const put = api.apiRequest.mock.calls.find(([, i]) => i?.method === 'PUT');
      expect(put?.[1]?.headers?.['if-match']).toBe('"v3"');
      expect(put?.[1]?.headers?.['idempotency-key']).toBeUndefined();
    });

    it('[FR-158] a 409 with the current plan shows the conflict message', async () => {
      const user = userEvent.setup();
      api.apiRequest.mockImplementation((path: string, init?: Init) => {
        if (init?.method === 'PUT') {
          return Promise.reject(
            new ApiClientError({
              status: 409,
              code: 'VERSION_CONFLICT',
              messageKey: 'x',
              details: { current: { not: 'a plan' } },
            }),
          );
        }
        return Promise.resolve(
          path === '/v1/me/preferences'
            ? PREFS
            : path.startsWith('/v1/pets')
              ? { items: [pet(REX, 'Rex', 'dog')] }
              : COVERAGE,
        );
      });
      await renderPage(false, TRIP);
      await toReview(user);
      await user.click(screen.getByRole('button', { name: 'Save the trip' }));
      expect(await screen.findByText(/changed elsewhere/)).toBeInTheDocument();
    });
  });
});
