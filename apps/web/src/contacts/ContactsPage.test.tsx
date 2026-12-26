import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ContactsPage } from './ContactsPage.tsx';
import { C1, C2, C3, contact, renderRoute } from './test-utils.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
});

const show = (lng: 'en' | 'fr' = 'en') =>
  renderRoute(<ContactsPage />, '/app/contacts', '/app/contacts', lng);

describe('ContactsPage', () => {
  it('[US-058] [FR-174] (CL-15) emergency first with a badge, then name order; actions; axe clean', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        contact({ contactId: C1, clinicName: 'Zeta', vetName: undefined }),
        contact({
          contactId: C2,
          clinicName: 'Alpha',
          vetName: undefined,
          phone: undefined,
          phoneE164: undefined,
        }),
        contact({
          contactId: C3,
          clinicName: 'Urgences Vétérinaires 24/7',
          vetName: undefined,
          emergency: true,
        }),
      ],
    });
    const { container } = await show();
    const rows = within((await screen.findAllByRole('list'))[0]!)
      .getAllByRole('listitem', { hidden: false })
      .filter((li) => li.querySelector('h2'));
    expect(rows.map((r) => within(r).getByRole('heading').textContent)).toEqual([
      'Urgences Vétérinaires 24/7',
      'Alpha',
      'Zeta',
    ]);
    expect(within(rows[0]!).getByText('Emergency')).toBeInTheDocument();
    expect(within(rows[0]!).getByRole('link', { name: /Call/ })).toHaveAttribute(
      'href',
      'tel:+33478000000',
    );
    expect(screen.getByRole('link', { name: 'Add a vet' })).toHaveAttribute(
      'href',
      '/app/contacts/new',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-058] empty state "No vets saved" with "Add a vet"; FR text too', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    await show('fr');
    expect(
      await screen.findByText('Aucun vétérinaire enregistré', { exact: false }),
    ).toBeInTheDocument();
  });

  it('[NFR-002] empty (EN), loading and error states are never blank', async () => {
    let release: (v: unknown) => void = () => undefined;
    api.apiRequest.mockImplementationOnce(() => new Promise((r) => (release = r)));
    await show();
    expect(screen.getByText('Loading contacts…')).toBeInTheDocument();
    release({ items: [] });
    expect(await screen.findByText('No vets saved')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add a vet' })).toBeInTheDocument();
  });

  it('[NFR-002] error state with retry', async () => {
    api.apiRequest.mockRejectedValueOnce(new Error('x'));
    await show();
    expect(await screen.findByText('Contacts could not be loaded. Try again.')).toBeInTheDocument();
    api.apiRequest.mockResolvedValueOnce({ items: [] });
    screen.getByRole('button', { name: 'Try again' }).click();
    expect(await screen.findByText('No vets saved')).toBeInTheDocument();
  });
});
