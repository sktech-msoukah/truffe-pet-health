import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { C1, C2, PET, contact, renderRoute } from '../../contacts/test-utils.tsx';
import { PrimaryVetCard } from './PrimaryVetCard.tsx';

const LIST = {
  items: [
    contact({ contactId: C1 }),
    contact({
      contactId: C2,
      clinicName: 'Cabinet des Lilas',
      vetName: undefined,
      phone: undefined,
      phoneE164: undefined,
    }),
  ],
};

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((_path: string, options?: { method?: string }) =>
    Promise.resolve(options?.method === 'PUT' ? { petId: PET, primaryVetContactId: C2 } : LIST),
  );
});

const show = (primary?: string, readOnly = false) =>
  renderRoute(
    <PrimaryVetCard petId={PET} petName="Rex" primaryVetContactId={primary} readOnly={readOnly} />,
    '/',
    '/',
  );

describe('PrimaryVetCard', () => {
  it('[US-058] [FR-175] shows the primary vet with tap actions (tel:+33478000000); axe clean', async () => {
    const { container } = await show(C1);
    expect(
      await screen.findByRole('link', { name: 'Clinique du Parc – Dr Martin' }),
    ).toHaveAttribute('href', `/app/contacts/${C1}`);
    expect(screen.getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+33478000000');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-058] [FR-174] (CL-15) "Choose a primary vet" sends PUT /primary-vet and announces it', async () => {
    await show(undefined);
    expect(await screen.findByText('No primary vet')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('Choose a primary vet'), C2);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.apiRequest).toHaveBeenCalledWith(
        `/v1/pets/${PET}/primary-vet`,
        expect.objectContaining({ method: 'PUT', body: { contactId: C2 } }),
      ),
    );
    expect(
      await screen.findByText('Cabinet des Lilas is now Rex’s primary vet.'),
    ).toBeInTheDocument();
  });

  it('[FR-174] choosing "No contact" clears the primary vet (contactId null)', async () => {
    await show(C1);
    await screen.findByRole('link', { name: /Clinique du Parc/ });
    await userEvent.selectOptions(screen.getByLabelText('Choose a primary vet'), '');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(api.apiRequest).toHaveBeenCalledWith(
        `/v1/pets/${PET}/primary-vet`,
        expect.objectContaining({ body: { contactId: null } }),
      ),
    );
  });

  it('[NFR-002] no contacts yet: invitation to add a vet; read-only pet: no chooser; error state', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    const first = await show();
    expect(await screen.findByText(/No saved contacts yet/)).toBeInTheDocument();
    expect(within(first.container).getByRole('link', { name: 'Add a vet' })).toHaveAttribute(
      'href',
      '/app/contacts/new',
    );
    first.unmount();

    api.apiRequest.mockResolvedValue(LIST);
    const second = await show(C1, true);
    await screen.findByRole('link', { name: /Clinique du Parc/ });
    expect(second.container.querySelector('select')).toBeNull();
    second.unmount();

    api.apiRequest.mockRejectedValue(new Error('x'));
    await show();
    expect(await screen.findByText('The primary vet could not be loaded.')).toBeInTheDocument();
  });
});
