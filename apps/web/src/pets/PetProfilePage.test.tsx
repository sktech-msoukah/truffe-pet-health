import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { initI18n } from '../i18n/index.ts';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  apiRequest: api.apiRequest,
}));

import { ApiClientError } from '../api/client.ts';
import { PetProfilePage } from './PetProfilePage.tsx';

const PET_ID = '01HZZZZZZZZZZZZZZZZZZZZZZA';

function detail(
  overrides: Record<string, unknown> = {},
  petOverrides: Record<string, unknown> = {},
) {
  return {
    pet: {
      petId: PET_ID,
      name: 'Rex',
      species: 'dog',
      status: 'active',
      createdAt: '2026-01-01T10:00:00Z',
      updatedAt: '2026-05-01T10:00:00Z',
      version: 3,
      sex: 'male',
      breed: 'Labrador',
      ...petOverrides,
    },
    identification: {
      type: 'microchip',
      number: '250268500123456',
      normalisedNumber: '250268500123456',
      version: 1,
      updatedAt: '2026-05-01T10:00:00Z',
    },
    passport: {
      number: 'FR123',
      issueDate: '2018-04-02',
      version: 1,
      updatedAt: '2026-05-01T10:00:00Z',
    },
    derived: {
      frenchCategoryApplicable: false,
      readOnly: false,
      identification: { isoCompliant: true },
      passport: {
        model: 'legacy-577-2013',
        modelDerived: true,
        acceptance: 'accepted_transitional',
        until: '2027-01-01',
        provisional: true,
      },
    },
    warnings: [],
    ...overrides,
  };
}

function StateProbe() {
  const state: unknown = useLocation().state;
  return <output data-testid="nav-state">{JSON.stringify(state)}</output>;
}

async function show(lng: 'en' | 'fr' = 'en', state?: unknown) {
  const i18n = await initI18n({ lng });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[{ pathname: `/app/pets/${PET_ID}`, state }]}>
          <StateProbe />
          <Routes>
            <Route path="/app/pets/:petId" element={<PetProfilePage />} />
            <Route path="/app/pets" element={<p>list page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => api.apiRequest.mockReset());
afterEach(() => {
  vi.restoreAllMocks();
});

describe('PetProfilePage', () => {
  it.each([
    ['created', 'Rex has been added.'],
    ['saved', 'Profile saved.'],
  ])(
    '[US-020] [FR-050] after a form save (%s) shows a polite status and clears the state; axe clean',
    async (kind, text) => {
      api.apiRequest.mockResolvedValue(detail());
      const { container } = await show('en', { petForm: kind });
      const message = await screen.findByText(text);
      const region = message.closest('[role="status"]');
      expect(region).not.toBeNull();
      expect(region).not.toHaveAttribute('aria-live', 'assertive');
      await waitFor(() => {
        expect(screen.getByTestId('nav-state')).toHaveTextContent('null');
      });
      expect(screen.getByText(text)).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    },
  );

  it('[US-020] shows no success message without the navigation state', async () => {
    api.apiRequest.mockResolvedValue(detail());
    await show('en', null);
    await screen.findByRole('heading', { name: 'Rex' });
    expect(screen.queryByText('Profile saved.')).toBeNull();
    expect(screen.queryByText('Rex has been added.')).toBeNull();
  });

  it('[US-021] [FR-050] shows the legacy passport text, identification, edit and weight links; axe clean', async () => {
    api.apiRequest.mockResolvedValue(detail());
    const { container } = await show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Rex' })).toBeInTheDocument();
    expect(screen.getByText(/Legacy model \(Regulation 577\/2013\)/)).toBeInTheDocument();
    expect(screen.getByText(/Accepted until .* \(transitional rule\)/)).toBeInTheDocument();
    expect(screen.getByText(/Rule being verified/)).toBeInTheDocument();
    expect(screen.getByText(/Microchip, 250268500123456/)).toBeInTheDocument();
    expect(screen.getByText(/Last modified on/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit profile' })).toHaveAttribute(
      'href',
      `/app/pets/${PET_ID}/edit`,
    );
    expect(screen.getByRole('link', { name: 'Weight log' })).toHaveAttribute(
      'href',
      `/app/pets/${PET_ID}/weight`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-022] [FR-055] "rex2" keeps the delete confirmation disabled, "Rex" enables it and deletes', async () => {
    api.apiRequest.mockResolvedValueOnce(detail());
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Rex permanently' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByLabelText('Type Rex to confirm');
    const confirm = within(dialog).getByRole('button', { name: 'Delete permanently' });
    await userEvent.type(input, 'rex2');
    expect(confirm).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, 'Rex');
    expect(confirm).toBeEnabled();
    api.apiRequest.mockResolvedValueOnce({ petId: PET_ID, status: 'deleting' });
    await userEvent.click(confirm);
    expect(await screen.findByText('list page')).toBeInTheDocument();
    expect(api.apiRequest).toHaveBeenCalledWith(
      `/v1/pets/${PET_ID}/deletion`,
      expect.objectContaining({ method: 'POST', body: { confirmName: 'Rex' } }),
    );
  });

  it('[US-022] [FR-054] archived pet shows the read-only notice and reactivate, hides edit; axe clean', async () => {
    api.apiRequest.mockResolvedValue(
      detail({ derived: { ...detail().derived, readOnly: true } }, { status: 'deceased' }),
    );
    const { container } = await show();
    expect(await screen.findByText(/Rex is archived. This page is read-only./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reactivate Rex' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit profile' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Photo' })).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-022] [FR-053] archiving asks for confirmation and sends If-Match from the version', async () => {
    api.apiRequest.mockResolvedValueOnce(detail());
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as deceased' }));
    const dialog = await screen.findByRole('dialog');
    api.apiRequest.mockResolvedValueOnce(detail({}, { status: 'deceased', version: 4 }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(api.apiRequest).toHaveBeenCalledWith(
      `/v1/pets/${PET_ID}/status`,
      expect.objectContaining({ body: { status: 'deceased' }, headers: { 'if-match': '"v3"' } }),
    );
  });

  it('[US-022] [FR-053] a version conflict offers to reload the profile', async () => {
    api.apiRequest.mockResolvedValueOnce(detail());
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as deceased' }));
    const dialog = await screen.findByRole('dialog');
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 409, code: 'VERSION_CONFLICT', messageKey: 'x' }),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('This profile changed elsewhere')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload the profile' })).toBeInTheDocument();
  });

  it('[US-021] [FR-056] photo: change, adjust the crop and remove are offered', async () => {
    api.apiRequest.mockResolvedValue(
      detail({
        photo: {
          photoId: '01HZZZZZZZZZZZZZZZZZZZZZZP',
          rev: 1,
          thumbUrl: 'https://img.example/t.jpg',
          displayUrl: 'https://img.example/d.jpg',
          sourceUrl: 'https://img.example/s.jpg',
          sourceWidth: 2000,
          sourceHeight: 1000,
          urlsExpireAt: '2026-05-01T11:00:00Z',
        },
      }),
    );
    await show();
    expect(await screen.findByRole('button', { name: 'Change the photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove the photo' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Adjust the crop' }));
    expect(await screen.findByRole('group', { name: 'Crop area' })).toBeInTheDocument();
  });

  it('[US-021] shows not-found and error states', async () => {
    api.apiRequest.mockRejectedValueOnce(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'x' }),
    );
    await show();
    expect(await screen.findByText(/does not exist or is no longer available/)).toBeInTheDocument();
  });

  it('[NFR-023] renders in French', async () => {
    api.apiRequest.mockResolvedValue(detail());
    await show('fr');
    expect(await screen.findByRole('link', { name: 'Modifier le profil' })).toBeInTheDocument();
  });

  it('[US-020] [CL-04] [FR-048] shows an approximate birth date as a month and year', async () => {
    api.apiRequest.mockResolvedValue(detail({}, { birthDate: { month: '2021-04' } }));
    await show();
    expect(await screen.findByText('Born around April 2021 (approximate)')).toBeInTheDocument();
  });

  it('[US-020] [CL-04] [FR-048] approximate birth date in French', async () => {
    api.apiRequest.mockResolvedValue(detail({}, { birthDate: { month: '2021-04' } }));
    await show('fr');
    expect(await screen.findByText('Né vers avril 2021 (approximatif)')).toBeInTheDocument();
  });

  it('[US-021] [CL-07] [FR-050] passport with the older or unknown model override', async () => {
    const base = detail();
    api.apiRequest.mockResolvedValue(
      detail({
        passport: { ...base.passport, modelOverride: 'older-unknown' },
        derived: {
          ...base.derived,
          passport: { model: 'older-unknown', modelDerived: false, acceptance: 'undetermined' },
        },
      }),
    );
    await show();
    expect(await screen.findByText(/Model: Older or unknown model/)).toBeInTheDocument();
    expect(screen.getByText(/Cannot be determined, ask your vet\./)).toBeInTheDocument();
  });

  it('[US-021] [CL-07] [FR-050] shows that the transitional acceptance has ended', async () => {
    const base = detail();
    api.apiRequest.mockResolvedValue(
      detail({
        derived: {
          ...base.derived,
          passport: {
            model: 'legacy-577-2013',
            modelDerived: true,
            acceptance: 'transition_ended',
            provisional: false,
          },
        },
      }),
    );
    await show();
    expect(await screen.findByText(/The transitional acceptance has ended\./)).toBeInTheDocument();
    expect(screen.queryByText(/Rule being verified/)).toBeNull();
  });

  describe('[FR-039] [CL-22] offline: write actions are disabled and nothing is sent', () => {
    const PHOTO = {
      photoId: '01HZZZZZZZZZZZZZZZZZZZZZZP',
      rev: 1,
      thumbUrl: 'https://img.example/t.jpg',
      displayUrl: 'https://img.example/d.jpg',
      sourceUrl: 'https://img.example/s.jpg',
      sourceWidth: 2000,
      sourceHeight: 1000,
      urlsExpireAt: '2026-05-01T11:00:00Z',
    };
    const writes = (): unknown[][] =>
      api.apiRequest.mock.calls.filter((c) => (c[1] as { method?: string } | undefined)?.method);

    it('status actions, delete and photo actions are disabled with the offline explanation', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      api.apiRequest.mockResolvedValue(detail({ photo: PHOTO }));
      await show();
      await screen.findByRole('heading', { level: 1, name: 'Rex' });
      for (const name of [
        'Mark as deceased',
        'Mark as rehomed',
        'Delete Rex permanently',
        'Remove the photo',
        'Adjust the crop',
        'Change the photo',
        'Take a photo',
      ]) {
        expect(screen.getByRole('button', { name })).toBeDisabled();
      }
      expect(
        screen.getAllByText('You are offline, try again when connected').length,
      ).toBeGreaterThan(0);
      await userEvent.click(screen.getByRole('button', { name: 'Remove the photo' }));
      expect(writes()).toHaveLength(0);
    });

    it('reactivation is disabled offline', async () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      api.apiRequest.mockResolvedValue(
        detail({ derived: { ...detail().derived, readOnly: true } }, { status: 'deceased' }),
      );
      await show();
      const button = await screen.findByRole('button', { name: 'Reactivate Rex' });
      expect(button).toBeDisabled();
      await userEvent.click(button);
      expect(writes()).toHaveLength(0);
    });

    it('DeletePetDialog: the confirm button stays disabled offline even with the right name', async () => {
      api.apiRequest.mockResolvedValue(detail());
      await show();
      await userEvent.click(await screen.findByRole('button', { name: 'Delete Rex permanently' }));
      const dialog = await screen.findByRole('dialog');
      await userEvent.type(within(dialog).getByLabelText('Type Rex to confirm'), 'Rex');
      const confirm = within(dialog).getByRole('button', { name: 'Delete permanently' });
      expect(confirm).toBeEnabled();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      window.dispatchEvent(new Event('offline'));
      await waitFor(() => {
        expect(confirm).toBeDisabled();
      });
      expect(
        within(dialog).getByText('You are offline, try again when connected'),
      ).toBeInTheDocument();
      await userEvent.click(confirm);
      expect(writes()).toHaveLength(0);
    });
  });
});
