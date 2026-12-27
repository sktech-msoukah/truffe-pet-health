import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithApp } from '../../documents/test-helpers.tsx';
import { MismatchDialog } from './MismatchDialog.tsx';

const base = {
  open: true,
  targetName: 'Rex',
  targetSuffix: '123',
  documentSuffix: '987',
  onResolve: vi.fn(),
  onClose: vi.fn(),
};

describe('MismatchDialog', () => {
  it('[FR-132] offers the three resolutions and focuses the first; axe clean', async () => {
    const onResolve = vi.fn();
    await renderWithApp(<MismatchDialog {...base} otherName="Mina" onResolve={onResolve} />);
    const dialog = await screen.findByRole('dialog', {
      name: 'The identification number does not match',
    });
    expect(screen.getByRole('button', { name: 'Assign to Mina' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', { name: 'Create a new pet' }));
    expect(onResolve).toHaveBeenCalledWith('new_pet');
    await userEvent.click(screen.getByRole('button', { name: 'Keep Rex and correct its number' }));
    expect(onResolve).toHaveBeenLastCalledWith('confirm_correction');
    await userEvent.click(screen.getByRole('button', { name: 'Assign to Mina' }));
    expect(onResolve).toHaveBeenLastCalledWith('assign_other');
    expect(await axe(dialog)).toHaveNoViolations();
  });

  it('[FR-132] without another pet "Assign to" is not offered', async () => {
    await renderWithApp(<MismatchDialog {...base} />);
    await screen.findByRole('dialog');
    expect(screen.queryByRole('button', { name: /^Assign to/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create a new pet' })).toHaveFocus();
  });
});
