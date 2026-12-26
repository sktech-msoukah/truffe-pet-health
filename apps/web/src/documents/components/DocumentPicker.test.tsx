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
import { PET, PET2, doc, docId, renderWithApp } from '../test-helpers.tsx';
import { DocumentPicker } from './DocumentPicker.tsx';

vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  api.apiRequest.mockReset();
});

const show = (onPick = vi.fn(), excludeIds: string[] = []) =>
  renderWithApp(
    <DocumentPicker
      open
      onClose={vi.fn()}
      petId={PET}
      petName="Rex"
      excludeIds={excludeIds}
      onPick={onPick}
    />,
  );

describe('DocumentPicker', () => {
  it('[US-043] [FR-117] (CL-10) offers available documents only, this pet first, minus the linked ones; axe clean', async () => {
    api.apiRequest.mockResolvedValue({
      items: [
        doc(1, { title: 'Other pet doc', petIds: [PET2] }),
        doc(2, { title: 'Rex invoice' }),
        doc(3, { title: 'Checking', status: 'processing' }),
        doc(4, { title: 'Already linked' }),
        doc(5, { title: 'Account doc', petIds: [] }),
      ],
    });
    const { baseElement } = await show(vi.fn(), [docId(4)]);
    const list = await screen.findByRole('list', { name: 'Choose a document' });
    const names = Array.from(list.querySelectorAll('li')).map(
      (li) => li.querySelector('.documents-picker__title')?.textContent,
    );
    expect(names).toEqual(['Rex invoice', 'Other pet doc', 'Account doc']);
    expect(screen.getAllByText('The document will also be attached to Rex.')).toHaveLength(2);
    expect(await axe(baseElement)).toHaveNoViolations();
  });

  it('[US-043] [FR-117] choosing a document hands it to the host; the search narrows the list', async () => {
    api.apiRequest.mockResolvedValue({
      items: [doc(1, { title: 'Passport' }), doc(2, { title: 'Invoice June' })],
    });
    const onPick = vi.fn();
    const user = userEvent.setup();
    await show(onPick);
    await user.type(await screen.findByLabelText('Search for a document'), 'inv');
    expect(screen.queryByText('Passport')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Invoice June/ }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ docId: docId(2) }));
  });

  it('[US-043] [FR-117] shows the empty and the error states', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    const first = await show();
    expect(await screen.findByText('No document available to link.')).toBeInTheDocument();
    first.unmount();
    api.apiRequest.mockRejectedValue(new Error('boom'));
    await show();
    expect(
      await screen.findByText('Documents could not be loaded. Try again.'),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    });
  });
});
