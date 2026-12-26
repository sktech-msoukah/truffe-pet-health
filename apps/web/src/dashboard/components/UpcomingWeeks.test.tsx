import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { item, show } from '../test-utils.tsx';
import { UpcomingWeeks } from './UpcomingWeeks.tsx';

describe('UpcomingWeeks', () => {
  it('[US-018] [FR-044] one labelled group per week, a course once with its dose count', async () => {
    const weeks = [
      {
        weekStart: '2027-03-08',
        items: [
          item({
            id: 'c',
            kind: 'course',
            category: 'medication',
            title: 'Antibiotic',
            doseCount: 14,
            state: 'scheduled',
            dueDate: '2027-03-08',
            actions: [],
          }),
          item({
            id: 'v',
            category: 'vaccination',
            title: 'Rabies booster',
            state: 'scheduled',
            dueDate: '2027-03-10',
            actions: [],
          }),
        ],
      },
      {
        weekStart: '2027-03-15',
        items: [
          item({ id: 'w', title: 'Flea', state: 'scheduled', dueDate: '2027-03-16', actions: [] }),
        ],
      },
    ];
    const { container } = await show(
      <UpcomingWeeks weeks={weeks} petNames={new Map([[weeks[0]!.items[0]!.petId, 'Rex']])} />,
    );
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(2);
    expect(screen.getByText('Antibiotic: 14 doses this week')).toBeInTheDocument();
    expect(screen.getAllByText('Antibiotic', { exact: false })).toHaveLength(1);
    expect(screen.getByText('Rabies booster')).toBeInTheDocument();
    expect(container.querySelectorAll('time')).toHaveLength(2);
    expect(await axe(container)).toHaveNoViolations();
  });
});
