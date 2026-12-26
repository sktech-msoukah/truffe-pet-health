import { useState, type ReactElement } from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { type ContactView } from '../../api/contacts.ts';
import { C1, C2, C3, contact, renderRoute } from '../test-utils.tsx';
import { VetContactPicker } from './VetContactPicker.tsx';

interface Init {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  api.apiRequest.mockReset();
});

function Harness({ initial = '' }: { initial?: string }): ReactElement {
  const [value, setValue] = useState(initial);
  const [last, setLast] = useState('none');
  return (
    <>
      <VetContactPicker
        id="vet"
        value={value}
        onChange={(c: ContactView | null) => {
          setValue(c?.contactId ?? '');
          setLast(c ? `${c.clinicName ?? ''}|${c.vetName ?? ''}` : 'cleared');
        }}
      />
      <output data-testid="last">{last}</output>
    </>
  );
}

const show = (initial = '') => renderRoute(<Harness initial={initial} />, '/x', '/x');

const LIST = {
  items: [
    contact({ contactId: C1, clinicName: 'Zeta', vetName: 'Dr Z' }),
    contact({ contactId: C2, clinicName: 'Alpha', vetName: undefined }),
    contact({ contactId: C3, clinicName: 'Urgences 24/7', vetName: undefined, emergency: true }),
  ],
};

describe('VetContactPicker', () => {
  it('[US-058] [FR-176] (CL-15) lists emergency clinics first, selecting reports the contact; axe clean', async () => {
    api.apiRequest.mockResolvedValue(LIST);
    const user = userEvent.setup();
    const { container } = await show();
    const select = await screen.findByLabelText('Saved contact');
    await waitFor(() => {
      expect(select).toBeEnabled();
    });
    const options = Array.from((select as HTMLSelectElement).options).map((o) => o.text);
    expect(options).toEqual(['No contact', 'Urgences 24/7', 'Alpha', 'Zeta – Dr Z']);
    expect(await axe(container)).toHaveNoViolations();
    await user.selectOptions(select, 'Zeta – Dr Z');
    expect(screen.getByTestId('last')).toHaveTextContent('Zeta|Dr Z');
    await user.selectOptions(select, 'No contact');
    expect(screen.getByTestId('last')).toHaveTextContent('cleared');
  });

  it('[US-058] [FR-176] a contact deleted since shows nothing selected', async () => {
    api.apiRequest.mockResolvedValue(LIST);
    await show('01JAAAAAAAAAAAAAAAAAAAAA99');
    const select = await screen.findByLabelText<HTMLSelectElement>('Saved contact');
    await waitFor(() => {
      expect(select).toBeEnabled();
    });
    expect(select.value).toBe('');
  });

  it('[US-058] [FR-176] "Add a vet" creates the contact inline and selects it without submitting the form', async () => {
    api.apiRequest.mockImplementation((path: string, init?: { method?: string }) =>
      init?.method === 'POST'
        ? Promise.resolve(
            contact({ contactId: C2, clinicName: 'Clinique du Parc', vetName: undefined }),
          )
        : Promise.resolve({ items: [] }),
    );
    const user = userEvent.setup();
    await show();
    await user.click(await screen.findByRole('button', { name: 'Add a vet' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter the clinic or vet name.');
    await user.type(screen.getByLabelText('Clinic'), 'Clinique du Parc{Enter}');
    await waitFor(() => {
      expect(screen.getByTestId('last')).toHaveTextContent('Clinique du Parc|');
    });
    const post = (api.apiRequest.mock.calls as [string, Init | undefined][]).find(
      ([, i]) => i?.method === 'POST',
    )?.[1];
    expect(post?.body).toEqual({ clinicName: 'Clinique du Parc' });
    expect(post?.headers?.['idempotency-key']).toBeTruthy();
    expect(screen.queryByLabelText('Clinic')).toBeNull();
  });

  it('[US-058] [FR-176] a failed contact list does not block the form', async () => {
    api.apiRequest.mockRejectedValue(new Error('boom'));
    await show();
    expect(await screen.findByText('Contacts could not be loaded. Try again.')).toBeInTheDocument();
  });
});
