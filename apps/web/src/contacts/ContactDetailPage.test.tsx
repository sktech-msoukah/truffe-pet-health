import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { ContactDetailPage } from './ContactDetailPage.tsx';
import { ACTIVE_PETS, C1, PET, contact, renderRoute } from './test-utils.tsx';

function route(overrides: Record<string, unknown> = {}) {
  api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
    if (path.startsWith('/v1/pets')) return Promise.resolve(ACTIVE_PETS);
    if (options?.method === 'DELETE') return Promise.resolve(undefined);
    return Promise.resolve(contact(overrides));
  });
}
const show = () =>
  renderRoute(<ContactDetailPage />, '/app/contacts/:contactId', `/app/contacts/${C1}`);

beforeEach(() => {
  api.apiRequest.mockReset();
});

describe('ContactDetailPage', () => {
  it('[US-058] [FR-175] (CL-16) tap actions, primary-for pets, edit link; axe clean', async () => {
    route({ primaryForPetIds: [PET], emergency: true });
    const { container } = await show();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Clinique du Parc – Dr Martin' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Call/ })).toHaveAttribute('href', 'tel:+33478000000');
    expect(screen.getByRole('link', { name: /Email/ })).toHaveAttribute(
      'href',
      'mailto:clinique@example.org',
    );
    expect(screen.getByRole('link', { name: /Open in maps/ })).toHaveAttribute(
      'href',
      expect.stringContaining('openstreetmap.org'),
    );
    expect(await screen.findByText('Rex')).toBeInTheDocument();
    expect(screen.getByText('Emergency')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit' })).toHaveAttribute(
      'href',
      `/app/contacts/${C1}/edit`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-174] (CL-19) delete dialog warns about the primary vet, sends If-Match and returns to the list', async () => {
    route({ primaryForPetIds: [PET] });
    await show();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this contact?' });
    expect(dialog).toHaveTextContent('keep its name as text');
    expect(dialog).toHaveTextContent('It is the primary vet of Rex.');
    await userEvent.click(screen.getByRole('button', { name: 'Delete contact' }));
    await waitFor(() =>
      expect(api.apiRequest).toHaveBeenCalledWith(
        `/v1/contacts/${C1}`,
        expect.objectContaining({ method: 'DELETE', headers: { 'if-match': '"v2"' } }),
      ),
    );
    expect(await screen.findByTestId('location')).toHaveTextContent('/app/contacts');
  });

  it('[NFR-002] not found and error states', async () => {
    api.apiRequest.mockRejectedValue(
      new ApiClientError({ status: 404, code: 'NOT_FOUND', messageKey: 'x' }),
    );
    await show();
    expect(await screen.findByText('This contact was not found.')).toBeInTheDocument();
  });
});
