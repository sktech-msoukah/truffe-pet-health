import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { REX, item, rex, show } from '../test-utils.tsx';
import { PetCard } from './PetCard.tsx';

const summary = (overdueCount: number, next = [item({ id: 'n1', state: 'scheduled' })]) => ({
  petId: REX,
  rabies: { status: 'unknown' as const },
  overdueCount,
  next,
});

describe('PetCard', () => {
  it('[US-018] [FR-042] shows name, species, rabies slot, overdue count (text + icon), next items and the profile link', async () => {
    const { container } = await show(<PetCard pet={rex} summary={summary(2)} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Rex' })).toBeInTheDocument();
    expect(screen.getByText('Species: Dog')).toBeInTheDocument();
    expect(screen.getByText('Rabies validity: not computed yet')).toBeInTheDocument();
    expect(screen.getByText('2 overdue')).toBeInTheDocument();
    expect(container.querySelector('.ui-status--overdue svg')).not.toBeNull();
    expect(screen.getByText(/Deworming/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See Rex’s profile' })).toHaveAttribute(
      'href',
      `/app/pets/${REX}`,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[US-018] [FR-042] nothing overdue and nothing planned', async () => {
    await show(<PetCard pet={rex} summary={summary(0, [])} />);
    expect(screen.getByText('Nothing overdue')).toBeInTheDocument();
    expect(screen.getByText('Nothing planned for now.')).toBeInTheDocument();
  });

  it('[FR-042] [OQ-6] a course counts as one item "next dose"', async () => {
    await show(
      <PetCard
        pet={rex}
        summary={summary(0, [
          item({
            id: 'c',
            kind: 'course',
            title: 'Antibiotic',
            dueDate: '2027-03-02',
            dueTime: '08:00',
            state: 'scheduled',
          }),
        ])}
      />,
    );
    expect(screen.getByText(/Antibiotic: next dose .* at 08:00/)).toBeInTheDocument();
  });
});
