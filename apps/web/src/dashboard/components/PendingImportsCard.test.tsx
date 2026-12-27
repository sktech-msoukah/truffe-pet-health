import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { show } from '../test-utils.tsx';
import { PendingImportsCard } from './PendingImportsCard.tsx';

const IMP = '01JIIIIIIIIIIIIIIIIIIIIIII';
const IMP2 = '01JJJJJJJJJJJJJJJJJJJJJJJJ';

// axe is slow on a loaded machine.
vi.setConfig({ testTimeout: 30_000 });

describe('PendingImportsCard', () => {
  it('[US-018] [FR-047] shows review now, deletion date, new pet label, more and see all, axe clean', async () => {
    const { container } = await show(
      <PendingImportsCard
        total={7}
        items={[
          {
            importId: IMP,
            status: 'ready_for_review',
            fileCount: 2,
            petName: 'Rex',
            deletesOn: '2027-04-01',
          },
          { importId: IMP2, status: 'confirming', fileCount: 1, deletesOn: '2027-04-02' },
        ]}
      />,
    );
    expect(
      screen.getByRole('heading', { level: 2, name: 'Imports to review' }),
    ).toBeInTheDocument();
    expect(screen.getByText('For Rex')).toBeInTheDocument();
    expect(screen.getByText('New pet from a passport')).toBeInTheDocument();
    expect(screen.getAllByText(/Deleted on .*2027/)).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Review now' })).toHaveAttribute(
      'href',
      `/app/imports/${IMP}/review`,
    );
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    expect(screen.getByText('5 more imports')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See all' })).toHaveAttribute('href', '/app/imports');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-047] renders nothing without items', async () => {
    const { container } = await show(<PendingImportsCard items={[]} />);
    expect(container.querySelector('section')).toBeNull();
  });
});
