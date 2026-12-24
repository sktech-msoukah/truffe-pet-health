import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';
import { PetFormPage } from './PetFormPage.tsx';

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

const PET_ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';
const PREFS = (homeCountry: string): object => ({
  displayName: 'Léa',
  language: 'en',
  timeZone: 'Europe/Paris',
  homeCountry,
  notify: {
    emailReminders: true,
    sendTime: '09:00',
    defaultLeadDays: [7, 0],
    weeklyDigest: false,
    importReadyEmails: true,
  },
  version: 3,
});
const DETAIL = {
  pet: {
    petId: PET_ID,
    name: 'Rex',
    species: 'dog',
    status: 'active',
    createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z',
    version: 2,
  },
  derived: { frenchCategoryApplicable: true, readOnly: false },
  warnings: [],
};

let homeCountry = 'FR';
let duplicates: { petId: string; name: string }[] = [];

beforeEach(() => {
  homeCountry = 'FR';
  duplicates = [];
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string, init?: Init) => {
    if (path === '/v1/me/preferences') return Promise.resolve(PREFS(homeCountry));
    if (path === '/v1/pets/identification-check') {
      return Promise.resolve({ normalised: '250268500123456', isoCompliant: true, duplicates });
    }
    if (path === '/v1/pets' && init?.method === 'POST') {
      return Promise.resolve({ ...DETAIL, pet: { ...DETAIL.pet, name: 'Milo' } });
    }
    if (path === `/v1/pets/${PET_ID}` && init?.method === 'PATCH') {
      return Promise.resolve({ ...DETAIL, pet: { ...DETAIL.pet, version: 3 } });
    }
    if (path === `/v1/pets/${PET_ID}`) return Promise.resolve(DETAIL);
    return Promise.reject(new Error(`unexpected ${path}`));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

async function renderPage(initialPath = '/app/pets/new'): Promise<ReturnType<typeof render>> {
  window.localStorage.clear();
  const i18n = await initI18n({ lng: 'en' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/app/pets/new" element={<PetFormPage />} />
            <Route path="/app/pets/:petId/edit" element={<PetFormPage />} />
            <Route path="/app/pets/:petId" element={<p>profile page</p>} />
            <Route path="/app/pets" element={<p>list page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

const calls = (path: string, method?: string): [string, Init | undefined][] =>
  api.apiRequest.mock.calls
    .filter(([p, i]) => p === path && (!method || i?.method === method))
    .map(([p, i]) => [p, i]);

describe('PetFormPage', () => {
  it('[US-020] [FR-048] flags both required fields and sends nothing', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole('button', { name: 'Save' }));
    expect((await screen.findAllByText('Enter the pet’s name.')).length).toBe(2);
    expect(screen.getAllByText('Choose the pet’s species.').length).toBe(2);
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(calls('/v1/pets', 'POST')).toHaveLength(0);
  });

  it('[US-020] [FR-058] [FR-051] a dog of a French owner sees the category and the Service-Public link', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.selectOptions(await screen.findByLabelText(/Species/), 'dog');
    expect(screen.getByLabelText('French category')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Service-Public/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('[US-020] [FR-058] a cat hides the French category', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.selectOptions(await screen.findByLabelText(/Species/), 'cat');
    expect(screen.queryByLabelText('French category')).toBeNull();
  });

  it('[US-020] [FR-051] a dog of a Belgian owner hides the French category', async () => {
    homeCountry = 'BE';
    const user = userEvent.setup();
    await renderPage();
    await user.selectOptions(await screen.findByLabelText(/Species/), 'dog');
    expect(screen.queryByLabelText('French category')).toBeNull();
  });

  it('[US-020] [FR-052] the duplicate warning names Rex and lets the user continue', async () => {
    duplicates = [{ petId: PET_ID, name: 'Rex' }];
    const user = userEvent.setup();
    await renderPage();
    await user.type(await screen.findByLabelText(/^Name/), 'Milo');
    await user.selectOptions(screen.getByLabelText(/Species/), 'cat');
    await user.selectOptions(screen.getByLabelText('Identification type'), 'microchip');
    await user.type(screen.getByLabelText(/^Number/), '250 268 500 123 456');
    await user.tab();
    expect(await screen.findByText(/already used by Rex/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls('/v1/pets', 'POST')).toHaveLength(1);
    });
    const [, init] = calls('/v1/pets', 'POST')[0] ?? [];
    expect(init?.body).toMatchObject({
      name: 'Milo',
      species: 'cat',
      identification: { type: 'microchip', number: '250 268 500 123 456' },
    });
    expect(init?.headers?.['idempotency-key']).toBeTruthy();
    expect(await screen.findByText('profile page')).toBeInTheDocument();
  });

  it('[US-020] [FR-049] a non-ISO microchip is warned, never blocked', async () => {
    api.apiRequest.mockImplementation((path: string) =>
      path === '/v1/me/preferences'
        ? Promise.resolve(PREFS('FR'))
        : Promise.resolve({ normalised: '123', isoCompliant: false, duplicates: [] }),
    );
    const user = userEvent.setup();
    await renderPage();
    await user.selectOptions(await screen.findByLabelText('Identification type'), 'microchip');
    await user.type(screen.getByLabelText(/^Number/), '123');
    await user.tab();
    expect(await screen.findByText(/not an ISO 11784\/11785 number/)).toBeInTheDocument();
  });

  it('[US-021] [FR-050] shows the passport model derived from the issue date as it is typed', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByLabelText('Add a passport'));
    fireEvent.change(screen.getByLabelText('Issue date'), { target: { value: '2020-05-01' } });
    expect(screen.getByTestId('passport-model')).toHaveTextContent(/Legacy model/);
    fireEvent.change(screen.getByLabelText('Issue date'), { target: { value: '2026-06-01' } });
    expect(screen.getByTestId('passport-model')).toHaveTextContent(/Regulation 2026\/705/);
    expect(screen.getByText(/Rule being verified/)).toBeInTheDocument();
  });

  it('[US-020] [FR-056] rejects a 15 MB file on the client with "maximum 10 MB"', async () => {
    await renderPage();
    const user = userEvent.setup();
    const input = await screen.findByTestId('filepicker-files');
    const file = new File(['x'], 'big.jpg', { type: 'image/jpeg' });
    Object.defineProperty(file, 'size', { value: 15 * 1024 * 1024 });
    await user.upload(input, file);
    expect(await screen.findByText('This file is too large: maximum 10 MB.')).toBeInTheDocument();
    expect(calls('/v1/pets', 'POST')).toHaveLength(0);
  });

  it('[US-020] [FR-057] offline: no request, the message shows and the values are kept', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const user = userEvent.setup();
    await renderPage();
    await user.type(await screen.findByLabelText(/^Name/), 'Milo');
    await user.selectOptions(screen.getByLabelText(/Species/), 'cat');
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await user.click(save);
    expect(
      await screen.findByText('You are offline, try again when connected'),
    ).toBeInTheDocument();
    expect(calls('/v1/pets', 'POST')).toHaveLength(0);
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Milo');
  });

  it('[US-020] [FR-039] the draft keeps the typed values and never a file', async () => {
    const user = userEvent.setup();
    await renderPage();
    await user.type(await screen.findByLabelText(/^Name/), 'Milo');
    await waitFor(() => {
      expect(window.sessionStorage.getItem('truffe.draft.pet-form-new')).toContain('Milo');
    });
    expect(window.localStorage.length).toBe(0);
  });

  it('[US-021] [FR-048] edit loads the pet and saves with If-Match', async () => {
    const user = userEvent.setup();
    await renderPage(`/app/pets/${PET_ID}/edit`);
    expect(await screen.findByRole('heading', { name: 'Edit Rex’s profile' })).toBeInTheDocument();
    const name = await screen.findByLabelText(/^Name/);
    await user.clear(name);
    await user.type(name, 'Rexy');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls(`/v1/pets/${PET_ID}`, 'PATCH')).toHaveLength(1);
    });
    const [, init] = calls(`/v1/pets/${PET_ID}`, 'PATCH')[0] ?? [];
    expect(init?.headers?.['if-match']).toBe('"v2"');
    expect(init?.body).toMatchObject({ name: 'Rexy' });
    expect(await screen.findByText('profile page')).toBeInTheDocument();
  });

  it('[NFR-022] has no axe violations (empty form and form with every section open)', async () => {
    const user = userEvent.setup();
    const { container } = await renderPage();
    await screen.findByLabelText(/^Name/);
    expect(await axe(container)).toHaveNoViolations();
    await user.selectOptions(screen.getByLabelText(/Species/), 'dog');
    await user.selectOptions(screen.getByLabelText('Identification type'), 'tattoo');
    await user.click(screen.getByLabelText('Add a passport'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    expect(await axe(container)).toHaveNoViolations();
  });
});
