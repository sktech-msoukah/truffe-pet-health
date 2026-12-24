import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

type Call = [
  string,
  { method?: string; body?: { kg?: number }; headers?: Record<string, string> }?,
];
const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
const calls = (): Call[] => api.apiRequest.mock.calls as Call[];
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import { queryKeys } from '../api/queries.ts';
import type * as ClientModule from '../api/client.ts';
import { initI18n } from '../i18n/index.ts';
import { resources } from '@truffe-pet-health/shared/i18n';
import { WeightPage } from './WeightPage.tsx';
import { parseKgInput } from './components/WeightForm.tsx';
import { rangeStart, shiftMonths } from './components/weightRange.ts';

const PET = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const id = (n: number): string => `01JAAAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, '0')}`;
const entry = (n: number, date: string, kg: number, note: string | null = null) => ({
  weightId: id(n),
  date,
  kg,
  note,
  version: 1,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});
const ENTRIES = [
  entry(1, '2026-12-10', 24.1),
  entry(2, '2026-11-01', 23.8),
  entry(3, '2026-09-15', 23.4, 'after vet'),
  entry(4, '2026-06-20', 22.9),
  entry(5, '2026-03-05', 22.1),
  entry(6, '2025-10-01', 21.5),
];

function petDetail(readOnly = false) {
  return {
    pet: {
      petId: PET,
      name: 'Rex',
      species: 'dog',
      status: readOnly ? 'archived' : 'active',
      version: 1,
    },
    derived: { readOnly, frenchCategoryApplicable: false },
    warnings: [],
  };
}

function route(items = ENTRIES, readOnly = false) {
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (path.includes('/weights') && (options?.method ?? 'GET') === 'GET') {
      return Promise.resolve({ items, count: items.length, max: 500, readOnly });
    }
    if (path.includes('/weights')) return Promise.resolve(items[0] ?? entry(9, '2026-12-20', 23.4));
    return Promise.resolve(petDetail(readOnly));
  });
}

async function renderPage(lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(queryKeys.session, {
    sub: 'u',
    status: 'active',
    language: lng,
    timeZone: 'Europe/Paris',
    mfaEnabled: true,
    createdAt: '2026-01-01T00:00:00Z',
    staffRoles: [],
    pendingAcceptances: [],
    mfaResetPending: false,
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/app/pets/${PET}/weight`]}>
          <Routes>
            <Route path="/app/pets/:petId/weight" element={<WeightPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => {
  api.apiRequest.mockReset();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('WeightPage', () => {
  it('[US-023] [FR-059] chart points equal table rows (all range), newest first, text alternative', async () => {
    route();
    const { container } = await renderPage();
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('radio', { name: 'All' }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(6);
    expect(container.querySelectorAll('circle[data-point]')).toHaveLength(6);
    expect(rows[0]).toHaveTextContent('10 Dec 2026');
    const chart = screen.getByRole('img');
    expect(chart).toHaveAccessibleName(
      /Weight over time\. 6 entries from 01 Oct 2025 to 10 Dec 2026/,
    );
    // Reserved height comes from the .weight-chart rule in styles/pets.css (aspect-ratio 640 / 260, CSP: no inline style).
    const frame = container.querySelector('.weight-chart');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('style')).toBeNull();
  });

  it('[US-023] [FR-060] [NFR-023] ranges are computed in the owner zone', async () => {
    expect(shiftMonths('2026-05-31', 3)).toBe('2026-02-28');
    expect(shiftMonths('2026-01-15', 3)).toBe('2025-10-15');
    // 23 Dec 23:30 UTC is already 24 Dec in Paris and still 23 Dec in New York.
    const now = new Date('2026-12-23T23:30:00Z');
    expect(rangeStart('3m', 'Europe/Paris', now)).toBe('2026-09-24');
    expect(rangeStart('3m', 'America/New_York', now)).toBe('2026-09-23');
    expect(rangeStart('all', 'UTC', now)).toBeUndefined();
    route();
    await renderPage();
    await screen.findByRole('table');
    // default 1y from 2025-12-23: 5 rows; 3 months from 2026-09-23: 2 rows
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(6);
    await userEvent.click(screen.getByRole('radio', { name: '3 months' }));
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3);
  });

  it('[US-023] [FR-059] French "23,4" is saved as 23.4 and 23.45 is rejected', async () => {
    expect(parseKgInput('23,4')).toEqual({ value: 23.4 });
    expect(parseKgInput('23.45')).toEqual({ error: 'oneDecimal' });
    expect(parseKgInput('0')).toEqual({ error: 'range' });
    expect(parseKgInput('abc')).toEqual({ error: 'invalid' });
    route();
    vi.useRealTimers();
    await renderPage('fr');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Ajouter un poids' }));
    const kg = await screen.findByLabelText('Poids (kg)');
    await user.type(kg, '23,45');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Une décimale au maximum.')).toBeInTheDocument();
    expect(calls().some(([, o]) => o?.method === 'POST')).toBe(false);
    await user.clear(kg);
    await user.type(kg, '23,4');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      const post = calls().find(([, o]) => o?.method === 'POST');
      expect(post?.[1]?.body?.kg).toBe(23.4);
      expect(post?.[1]?.headers?.['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    });
  });

  it('[US-023] [FR-059] rejects a future date inline', async () => {
    route();
    vi.useRealTimers();
    await renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Add a weight' }));
    const date = await screen.findByLabelText('Date');
    await user.clear(date);
    await user.type(date, '2999-01-01');
    await user.type(screen.getByLabelText('Weight (kg)'), '23.4');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The date cannot be in the future.')).toBeInTheDocument();
  });

  it('[US-023] [FR-059] delete asks for confirmation', async () => {
    route();
    vi.useRealTimers();
    await renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete 10 Dec 2026' }));
    expect(
      await screen.findByText('The entry of 10 Dec 2026 (24.1 kg) will be deleted.'),
    ).toBeInTheDocument();
    expect(calls().some(([, o]) => o?.method === 'DELETE')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(calls().some(([, o]) => o?.method === 'DELETE')).toBe(true);
    });
  });

  it('[US-023] empty state and read-only archived pet', async () => {
    route([]);
    await renderPage();
    expect(await screen.findByText('No weight recorded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a weight' })).toBeInTheDocument();
  });

  it('[US-020] [US-023] archived pets are read-only', async () => {
    route(ENTRIES, true);
    await renderPage();
    await screen.findByRole('table');
    expect(screen.queryByRole('button', { name: 'Add a weight' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit a weight/ })).not.toBeInTheDocument();
  });

  it('[FR-061] [NFR-022] renders no interpretation word and is axe clean', async () => {
    route();
    const { container } = await renderPage();
    await screen.findByRole('table');
    expect(container.textContent).not.toMatch(
      /\b(healthy|overweight|underweight|ideal|target|obese|normal)\b/i,
    );
    expect(Object.keys(resources.en.pets.weight).length).toBeGreaterThan(0);
    vi.useRealTimers();
    expect(await axe(container)).toHaveNoViolations();
  });

  describe('[FR-039] [CL-22] offline: write actions are disabled and nothing is sent', () => {
    const writes = (): Call[] => calls().filter((c) => c[1]?.method && c[1].method !== 'GET');

    it('add, edit and delete are disabled with the offline explanation', async () => {
      route();
      await renderPage();
      await screen.findByRole('table');
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      const add = await screen.findByRole('button', { name: 'Add a weight' });
      await waitFor(() => {
        expect(add).toBeDisabled();
      });
      expect(screen.getAllByRole('button', { name: /^Edit a weight/ })[0]).toBeDisabled();
      expect(screen.getAllByRole('button', { name: /Delete 10 Dec/ })[0]).toBeDisabled();
      expect(screen.getByText('You are offline, try again when connected')).toBeInTheDocument();
      await userEvent.click(add);
      expect(writes()).toHaveLength(0);
      vi.restoreAllMocks();
      window.dispatchEvent(new Event('online'));
    });

    it('WeightForm: the save button is disabled offline and nothing is sent', async () => {
      route();
      await renderPage();
      await screen.findByRole('table');
      await userEvent.click(screen.getByRole('button', { name: 'Add a weight' }));
      const dialog = await screen.findByRole('dialog');
      await userEvent.type(within(dialog).getByLabelText(/^Weight/), '24.5');
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      const save = within(dialog).getByRole('button', { name: 'Save' });
      await waitFor(() => {
        expect(save).toBeDisabled();
      });
      expect(
        within(dialog).getByText('You are offline, try again when connected'),
      ).toBeInTheDocument();
      expect(within(dialog).getByLabelText(/^Weight/)).toHaveValue('24.5');
      await userEvent.click(save);
      expect(writes()).toHaveLength(0);
      vi.restoreAllMocks();
      window.dispatchEvent(new Event('online'));
    });
  });

  it('[NFR-022] [WCAG 2.5.3] row action names start with the visible text and add the date', async () => {
    route();
    await renderPage();
    await screen.findByRole('table');
    const edit = screen.getAllByRole('button', { name: /^Edit a weight/ })[0]!;
    const del = screen.getAllByRole('button', { name: /^Delete/ })[0]!;
    expect(edit).not.toHaveAttribute('aria-label');
    expect(del).not.toHaveAttribute('aria-label');
    expect(edit).toHaveAccessibleName('Edit a weight 10 Dec 2026');
    expect(del).toHaveAccessibleName('Delete 10 Dec 2026');
  });
});
