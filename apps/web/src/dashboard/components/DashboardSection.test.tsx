import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { show } from '../test-utils.tsx';
import { DashboardSection } from './DashboardSection.tsx';

describe('DashboardSection', () => {
  it('[FR-046] [FR-047] an absent slot renders nothing (no heading, no element)', async () => {
    const { container } = await show(
      <DashboardSection id="trips" title="Trips" items={undefined} hideWhenEmpty>
        <p>content</p>
      </DashboardSection>,
    );
    expect(screen.queryByRole('heading', { name: 'Trips' })).not.toBeInTheDocument();
    expect(container.querySelector('section')).toBeNull();
    expect(screen.queryByText('content')).not.toBeInTheDocument();
  });

  it('[FR-046] an empty slot renders nothing; a filled slot renders its heading and the items', async () => {
    await show(
      <DashboardSection id="imports" title="Documents" items={[]} hideWhenEmpty>
        <p>content</p>
      </DashboardSection>,
    );
    expect(screen.queryByRole('heading', { name: 'Documents' })).not.toBeInTheDocument();
    await show(
      <DashboardSection id="trips" title="Trips" items={[{ a: 1 }]} hideWhenEmpty>
        {(items) => <p>{`${String(items.length)} trip`}</p>}
      </DashboardSection>,
    );
    expect(screen.getByRole('region', { name: 'Trips' })).toBeInTheDocument();
    expect(screen.getByText('1 trip')).toBeInTheDocument();
  });
});
