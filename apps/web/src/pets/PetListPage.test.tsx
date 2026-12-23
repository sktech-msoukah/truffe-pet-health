import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { PetListPage } from './PetListPage.tsx';

const ID_REX = '01HZZZZZZZZZZZZZZZZZZZZZZA';
const ID_OLD = '01HZZZZZZZZZZZZZZZZZZZZZZB';

function page(items: unknown[], activePets: number, extra: Record<string, unknown> = {}) {
  return { items, limits: { activePets, maxActivePets: 5 }, ...extra };
}

const rex = {
  petId: ID_REX,
  name: 'Rex',
  species: 'dog',
  status: 'active',
  updatedAt: '2026-05-01T10:00:00Z',
};

async function show(url: string, lng: 'en' | 'fr' = 'en') {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[url]}>
          <PetListPage />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => api.apiRequest.mockReset());

describe('PetListPage', () => {
  it('[US-020] [FR-057] lists active pets, offers "Add a pet" and is axe clean', async () => {
    api.apiRequest.mockResolvedValue(page([rex], 1));
    const { container } = await show('/app/pets');
    expect(await screen.findByRole('link', { name: /Rex/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add a pet' })).toHaveAttribute(
      'href',
      '/app/pets/new',
    );
    expect(screen.getByText('1 of 5 active pets')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-020] [FR-057] shows the loading state before the data', async () => {
    let release: (value: unknown) => void = () => undefined;
    api.apiRequest.mockReturnValue(new Promise((resolve) => (release = resolve)));
    await show('/app/pets');
    expect(screen.getByRole('status')).toHaveTextContent('Loading your pets…');
    release(page([], 0));
    expect(await screen.findByText('No pets yet')).toBeInTheDocument();
  });

  it('[US-020] [FR-057] at the limit, "Add a pet" is disabled and the limit message is shown', async () => {
    api.apiRequest.mockResolvedValue(page([rex], 5));
    const { container } = await show('/app/pets');
    expect(await screen.findByRole('button', { name: 'Add a pet' })).toBeDisabled();
    expect(screen.getByText('Active pet limit reached')).toBeInTheDocument();
    expect(screen.getByText(/up to 5 active pets/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-020] shows the empty state with the first-pet action', async () => {
    api.apiRequest.mockResolvedValue(page([], 0));
    await show('/app/pets');
    expect(await screen.findByText('No pets yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add your first pet' })).toBeInTheDocument();
  });

  it('[US-020] shows an error with a retry action', async () => {
    api.apiRequest.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(page([rex], 1));
    await show('/app/pets');
    expect(await screen.findByRole('alert')).toHaveTextContent('Your pets could not be loaded');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: /Rex/ })).toBeInTheDocument();
  });

  it('[US-022] [FR-054] archived view shows status and date, is paginated and axe clean', async () => {
    api.apiRequest
      .mockResolvedValueOnce(
        page(
          [
            {
              ...rex,
              petId: ID_OLD,
              name: 'Milo',
              status: 'deceased',
              statusChangedAt: '2026-03-02T09:00:00Z',
            },
          ],
          1,
          { nextCursor: 'c1' },
        ),
      )
      .mockResolvedValueOnce(page([{ ...rex, petId: ID_REX, name: 'Luna', status: 'rehomed' }], 1));
    const { container } = await show('/app/pets?view=archived');
    expect(await screen.findByRole('link', { name: /Milo/ })).toBeInTheDocument();
    expect(screen.getByText(/Deceased on/)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('link', { name: /Luna/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull());
    expect(api.apiRequest.mock.calls[1]?.[0]).toContain('cursor=c1');
  });

  it('[NFR-023] renders in French', async () => {
    api.apiRequest.mockResolvedValue(page([rex], 5));
    await show('/app/pets', 'fr');
    expect(await screen.findByRole('button', { name: 'Ajouter un animal' })).toBeDisabled();
    expect(screen.getByText('5 animaux actifs sur 5')).toBeInTheDocument();
  });
});
