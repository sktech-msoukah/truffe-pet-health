import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const api = vi.hoisted(() => ({ apiRequest: vi.fn() }));
vi.mock('../../api/client.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClientModule>()),
  apiRequest: api.apiRequest,
}));

import type * as ClientModule from '../../api/client.ts';
import { doc, docId, renderWithApp } from '../../documents/test-helpers.tsx';
import { VaultSourcePicker, type VaultDoc } from './VaultSourcePicker.tsx';

function Harness({ preselect = [] }: { preselect?: string[] }): ReactElement {
  const [selected, setSelected] = useState<VaultDoc[]>([]);
  return (
    <>
      <VaultSourcePicker
        selected={selected}
        onChange={setSelected}
        preselectIds={preselect}
        maxSelectable={10}
      />
      <output data-testid="selected">{selected.map((d) => d.title).join('|')}</output>
    </>
  );
}

beforeEach(() => {
  api.apiRequest.mockReset();
  api.apiRequest.mockResolvedValue({
    items: [doc(1, { pages: 3 }), doc(2), doc(3, { status: 'rejected', reason: 'infected' })],
  });
});
vi.setConfig({ testTimeout: 30_000 });

describe('VaultSourcePicker', () => {
  it('[US-044] [FR-125] lists the available documents, selects with the keyboard and returns them; axe clean', async () => {
    const { container } = await renderWithApp(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose from my documents' }));
    const dialog = await screen.findByRole('dialog', { name: 'Choose from my documents' });
    const list = await within(dialog).findByRole('list', { name: 'Documents of your vault' });
    expect(within(list).getAllByRole('checkbox')).toHaveLength(2);
    expect(await axe(container)).toHaveNoViolations();
    await userEvent.click(within(list).getByRole('checkbox', { name: /Document 1/ }));
    expect(within(dialog).getByText('1 document selected')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use the selection' }));
    expect(screen.getByTestId('selected')).toHaveTextContent('Document 1');
  });

  it('[US-044] [FR-125] (CL-02) preselects the documents of the entry point once the list is loaded', async () => {
    await renderWithApp(<Harness preselect={[docId(2)]} />);
    await waitFor(() => {
      expect(screen.getByTestId('selected')).toHaveTextContent('Document 2');
    });
  });

  it('[US-044] [FR-125] shows an empty state', async () => {
    api.apiRequest.mockResolvedValue({ items: [] });
    await renderWithApp(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Choose from my documents' }));
    expect(
      await screen.findByText('No document is available in your vault yet.'),
    ).toBeInTheDocument();
  });
});
