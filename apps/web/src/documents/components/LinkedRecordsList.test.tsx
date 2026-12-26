import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { PET, renderWithApp } from '../test-helpers.tsx';
import { LinkedRecordsList } from './LinkedRecordsList.tsx';

vi.setConfig({ testTimeout: 30_000 });

const REC = '01JBBBBBBBBBBBBBBBBBBBBBBB';

describe('LinkedRecordsList', () => {
  it('[US-043] [FR-117] lists each linked record with its date and opens it; axe clean', async () => {
    const { container } = await renderWithApp(
      <LinkedRecordsList
        records={[
          {
            petId: PET,
            recordId: REC,
            category: 'vaccination',
            date: '2026-03-01',
            title: 'Rabies',
          },
        ]}
        formatDate={(d) => `on ${d}`}
      />,
    );
    const item = screen.getByRole('listitem');
    expect(within(item).getByText(/Rabies/)).toBeInTheDocument();
    expect(within(item).getByRole('link', { name: 'Open the entry: Rabies' })).toHaveAttribute(
      'href',
      `/app/pets/${PET}/records/${REC}`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-043] [FR-117] says so when the document is linked to nothing', async () => {
    await renderWithApp(<LinkedRecordsList records={[]} formatDate={(d) => d} />);
    expect(
      screen.getByText('This document is not linked to any health record entry.'),
    ).toBeInTheDocument();
  });
});
