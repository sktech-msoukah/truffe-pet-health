import { type DashboardPet } from '@truffe-pet-health/shared/api/dashboard';
import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { REX, item, rex, show } from '../test-utils.tsx';
import { PetCard } from './PetCard.tsx';

const summary = (
  overdueCount: number,
  next = [item({ id: 'n1', state: 'scheduled' })],
  rabies: DashboardPet['rabies'] = { status: 'unknown' },
): DashboardPet => ({
  petId: REX,
  rabies,
  overdueCount,
  next,
});

describe('PetCard', () => {
  it('[US-018] [FR-042] shows name, species, rabies slot, overdue count (text + icon), next items and the profile link', async () => {
    const { container } = await show(<PetCard pet={rex} summary={summary(2)} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Rex' })).toBeInTheDocument();
    expect(screen.getByText('Species: Dog')).toBeInTheDocument();
    expect(screen.getByText('Rabies: unknown')).toBeInTheDocument();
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

  it.each([
    [
      { status: 'valid', validUntil: '2027-02-28', daysLeft: 92 },
      'Rabies: valid until 28 Feb 2027 (92 days left)',
    ],
    [
      { status: 'not_yet_valid', validFrom: '2027-03-22' },
      'Rabies: not yet valid, valid from 22 Mar 2027',
    ],
    [{ status: 'expired', endedOn: '2027-02-28' }, 'Rabies: expired on 28 Feb 2027'],
    [{ status: 'invalid', failedRule: 'RULE-RAB-1' }, 'Rabies: invalid (Chip before vaccination)'],
    [{ status: 'unknown', missing: ['rules_unavailable'] }, 'Rabies: rules being verified'],
  ] as [DashboardPet['rabies'], string][])(
    '[FR-042] [FR-154] the rabies card text for %j',
    async (rabies, text) => {
      const { container } = await show(<PetCard pet={rex} summary={summary(0, [], rabies)} />);
      expect(screen.getByText(text)).toBeInTheDocument();
      expect(container.querySelector('.dashboard-card__rabies svg')).not.toBeNull();
      expect(
        screen.getByRole('link', { name: 'See the explanation of the rabies status' }),
      ).toHaveAttribute('href', `/app/pets/${REX}#rabies`);
      expect(screen.queryByText('Rabies validity: not computed yet')).toBeNull();
    },
  );

  it('[FR-042] French card text with the French date format', async () => {
    await show(
      <PetCard
        pet={rex}
        summary={summary(0, [], { status: 'valid', validUntil: '2027-02-28', daysLeft: 1 })}
      />,
      'fr',
    );
    expect(
      screen.getByText(/Rage : valide jusqu’au 28\/02\/2027 \(1 jour restant\)/),
    ).toBeInTheDocument();
  });
});
