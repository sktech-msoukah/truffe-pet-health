import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { GroupAssignment, useGroupTitle } from './GroupAssignment.tsx';
import { PET, PET2 } from './review-test-helpers.ts';

const group = (
  extra: Record<string, unknown> = {},
): Parameters<typeof GroupAssignment>[0]['group'] =>
  ({
    groupId: 'g1',
    label: 'g1',
    proposalCount: 2,
    assignment: { kind: 'pet', petId: PET },
    ...extra,
  }) as never;

const pets = [
  { petId: PET, name: 'Rex' },
  { petId: PET2, name: 'Mina' },
];

describe('GroupAssignment', () => {
  it('[FR-132] assigns a group to another pet or a new pet; axe clean', async () => {
    const onAssign = vi.fn();
    const { container } = await renderWithApp(
      <GroupAssignment
        group={group()}
        title="Pet 1"
        pets={pets}
        onAssign={onAssign}
        onResolve={vi.fn()}
      />,
    );
    const select = screen.getByRole('combobox', { name: 'Assign this group to: Pet 1' });
    expect(select).toHaveValue(PET);
    await userEvent.selectOptions(select, PET2);
    expect(onAssign).toHaveBeenCalledWith('g1', { kind: 'pet', petId: PET2 });
    await userEvent.selectOptions(select, 'new');
    expect(onAssign).toHaveBeenLastCalledWith('g1', { kind: 'new_pet' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-132] flags a shared target and an unresolved mismatch', async () => {
    const onResolve = vi.fn();
    await renderWithApp(
      <GroupAssignment
        group={group({
          sharedTargetWarning: true,
          mismatch: { targetNumberSuffix: '1', documentNumberSuffix: '2' },
        })}
        title="Pet 1"
        pets={pets}
        onAssign={vi.fn()}
        onResolve={onResolve}
      />,
    );
    expect(screen.getByText(/assigned to the same pet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resolve the mismatch' }));
    expect(onResolve).toHaveBeenCalledWith('g1');
  });

  it('[FR-136] group titles: chip suffix, name, plain and unassigned', async () => {
    function Titles(): React.ReactElement {
      const title = useGroupTitle();
      return (
        <ul>
          <li>{title({ groupId: 'g1', labelParams: { index: 1, chipSuffix: '123' } })}</li>
          <li>{title({ groupId: 'g2', labelParams: { index: 2, name: 'Rex' } })}</li>
          <li>{title({ groupId: 'g3' })}</li>
          <li>{title({ groupId: 'unassigned' })}</li>
        </ul>
      );
    }
    await renderWithApp(<Titles />);
    expect(screen.getByText('Pet 1 (chip …123)')).toBeInTheDocument();
    expect(screen.getByText('Pet 2 (Rex)')).toBeInTheDocument();
    expect(screen.getByText('Pet 3')).toBeInTheDocument();
    expect(screen.getByText('Unassigned pages')).toBeInTheDocument();
  });
});
