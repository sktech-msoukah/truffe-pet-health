import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { DayCell, type DayCellProps } from './DayCell.tsx';

function grid(props: Partial<DayCellProps> = {}, children?: React.ReactNode) {
  const onSelect = vi.fn();
  const utils = render(
    <div role="grid" aria-label="Mars 2027">
      <div role="row">
        <DayCell
          date="2027-03-01"
          dayNumber={1}
          label="lundi 1 mars 2027"
          onSelect={onSelect}
          tabIndex={0}
          {...props}
        >
          {children}
        </DayCell>
      </div>
    </div>,
  );
  return { onSelect, ...utils };
}

describe('DayCell', () => {
  it('[FR-084] exposes a gridcell named by its date with aria-selected', () => {
    grid({ selected: true });
    const cell = screen.getByRole('gridcell', { name: 'lundi 1 mars 2027' });
    expect(cell).toHaveAttribute('aria-selected', 'true');
    expect(cell).toHaveAttribute('data-date', '2027-03-01');
    expect(cell).not.toHaveAttribute('style');
  });

  it('[FR-087] selects on click, Enter and Space', async () => {
    const user = userEvent.setup();
    const { onSelect } = grid();
    const cell = screen.getByRole('gridcell');
    await user.click(cell);
    cell.focus();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onSelect).toHaveBeenCalledWith('2027-03-01');
  });

  it('[NFR-022] keys and clicks on an inner item do not select the day', async () => {
    const user = userEvent.setup();
    const { onSelect } = grid({}, <button type="button">Vermifuge</button>);
    await user.click(screen.getByRole('button', { name: 'Vermifuge' }));
    await user.keyboard('{Enter}');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('[FR-094] adds the drop-target class and a non-colour today cue', () => {
    grid({ dropTarget: true, today: true, todayLabel: 'Aujourd’hui' });
    const cell = screen.getByRole('gridcell');
    expect(cell).toHaveClass('is-drop-target', 'is-today');
    expect(cell).toHaveAttribute('aria-current', 'date');
    expect(screen.getByText('Aujourd’hui')).toHaveClass('visually-hidden');
  });

  it('[NFR-022] roving tabindex is passed through', () => {
    grid({ tabIndex: -1 });
    expect(screen.getByRole('gridcell')).toHaveAttribute('tabindex', '-1');
  });

  it('[NFR-022] has no axe violations', async () => {
    const { container } = grid(
      { selected: true, today: true, todayLabel: 'Aujourd’hui' },
      <button type="button">Vermifuge</button>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
