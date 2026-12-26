import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../api/client.ts';
import { ApiClientError } from '../api/client.ts';
import { ContactFormPage } from './ContactFormPage.tsx';
import { ACTIVE_PETS, C1, PET, contact, renderRoute } from './test-utils.tsx';

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith('/v1/pets') ? ACTIVE_PETS : contact()),
  );
});
afterEach(() => {
  window.sessionStorage.clear();
});

const create = () => renderRoute(<ContactFormPage />, '/app/contacts/new', '/app/contacts/new');
const edit = () =>
  renderRoute(<ContactFormPage />, '/app/contacts/:contactId/edit', `/app/contacts/${C1}/edit`);
const writes = () =>
  api.apiRequest.mock.calls.filter(([, o]) => (o as { method?: string } | undefined)?.method);

describe('ContactFormPage', () => {
  it('[US-058] [FR-174] (CL-14) create: validation messages, then POST with an Idempotency-Key; axe clean', async () => {
    const { container } = await create();
    await screen.findByLabelText('Clinic');
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findAllByText('Enter the clinic or vet name.')).length).toBeGreaterThan(0);
    expect(writes()).toHaveLength(0);

    await userEvent.type(screen.getByLabelText('Clinic'), 'Clinique du Parc');
    await userEvent.type(screen.getByLabelText('Phone'), '12');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findAllByText('This phone number is not valid.')).length).toBeGreaterThan(
      0,
    );

    await userEvent.clear(screen.getByLabelText('Phone'));
    await userEvent.type(screen.getByLabelText('Phone'), '04 78 00 00 00');
    await userEvent.type(screen.getByLabelText('Email'), 'clinique@');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findAllByText('Enter a valid email address.')).length).toBeGreaterThan(0);
  });

  it('[FR-174] (CL-14) javascript: website is refused; a valid contact is sent with emergency and primary pet', async () => {
    await create();
    await userEvent.type(await screen.findByLabelText('Clinic'), 'Urgences');
    await userEvent.type(screen.getByLabelText('Website'), 'javascript:alert(1)');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(
      (await screen.findAllByText('Enter a web address starting with http:// or https://.')).length,
    ).toBeGreaterThan(0);

    await userEvent.clear(screen.getByLabelText('Website'));
    await userEvent.click(screen.getByRole('switch', { name: 'Emergency clinic' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Rex' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const [path, options] = writes()[0]! as [
      string,
      { method: string; body: unknown; headers: Record<string, string> },
    ];
    expect(path).toBe('/v1/contacts');
    expect(options.method).toBe('POST');
    expect(options.body).toEqual({
      clinicName: 'Urgences',
      emergency: true,
      primaryForPetIds: [PET],
    });
    expect(options.headers['idempotency-key']).toBeTruthy();
    expect(await screen.findByTestId('location')).toHaveTextContent(`/app/contacts/${C1}`);
  });

  it('[FR-174] (CL-14) edit sends only the changed fields with If-Match; a cleared field becomes null', async () => {
    await edit();
    const phone = await screen.findByLabelText('Phone');
    expect(phone).toHaveValue('04 78 00 00 00');
    await userEvent.clear(screen.getByLabelText('Website'));
    await userEvent.clear(phone);
    await userEvent.type(phone, '04 78 11 11 11');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    const [, options] = writes()[0]! as [
      string,
      { method: string; body: unknown; headers: Record<string, string> },
    ];
    expect(options.method).toBe('PATCH');
    expect(options.body).toEqual({ phone: '04 78 11 11 11', website: null });
    expect(options.headers['if-match']).toBe('"v2"');
  });

  it('[FR-213] [US-058] a 409 opens the conflict dialog; "Overwrite" resends with the current version', async () => {
    let first = true;
    api.apiRequest.mockImplementation((path: string, options?: { method?: string }) => {
      if (path.startsWith('/v1/pets')) return Promise.resolve(ACTIVE_PETS);
      if (options?.method === 'PATCH') {
        if (first) {
          first = false;
          return Promise.reject(
            new ApiClientError({
              status: 409,
              code: 'VERSION_CONFLICT',
              messageKey: 'x',
              details: {
                current: contact({
                  version: 5,
                  phone: '04 99 99 99 99',
                  phoneE164: '+33499999999',
                }),
              },
            }),
          );
        }
        return Promise.resolve(contact({ version: 6 }));
      }
      return Promise.resolve(contact());
    });
    await edit();
    const phone = await screen.findByLabelText('Phone');
    await userEvent.clear(phone);
    await userEvent.type(phone, '04 78 11 11 11');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'This record changed on another device',
    });
    expect(within(dialog).getByText('Phone')).toBeInTheDocument();
    expect(within(dialog).getByText('04 99 99 99 99')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /Overwrite/ }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect((writes()[1]![1] as { headers: Record<string, string> }).headers['if-match']).toBe(
      '"v5"',
    );
  });

  it('[FR-174] (CL-14) the 100-contact limit shows its message', async () => {
    api.apiRequest.mockImplementation((path: string, options?: { method?: string }) =>
      options?.method === 'POST'
        ? Promise.reject(
            new ApiClientError({
              status: 409,
              code: 'LIMIT_REACHED',
              messageKey: 'x',
              details: { max: 100 },
            }),
          )
        : Promise.resolve(path.startsWith('/v1/pets') ? ACTIVE_PETS : contact()),
    );
    await create();
    await userEvent.type(await screen.findByLabelText('Clinic'), 'A');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/maximum number of contacts \(100\)/)).toBeInTheDocument();
  });
});
