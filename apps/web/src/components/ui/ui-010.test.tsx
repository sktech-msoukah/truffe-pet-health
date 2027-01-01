import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { OVERALL_STATUSES, OverallBadge, Stepper, ZoneLabel } from './index.ts';

const LABELS = {
  pass: 'Appears ready',
  action_needed: 'Action needed',
  fail: 'Not ready',
  cannot_determine: 'Cannot determine',
  not_covered: 'Not covered',
} as const;

const STEPS = [
  { id: 'a', label: 'Route', stateText: 'Done' },
  { id: 'b', label: 'Pets', stateText: 'Done' },
  { id: 'c', label: 'Dates', stateText: 'Current' },
  { id: 'd', label: 'Review', stateText: 'Upcoming' },
];

describe('010 design-system additions', () => {
  it('[FR-163] [NFR-022] OverallBadge: each status has a visible text label and an icon', async () => {
    const { container } = render(
      <ul>
        {OVERALL_STATUSES.map((s) => (
          <li key={s}>
            <OverallBadge status={s} label={LABELS[s]} />
          </li>
        ))}
      </ul>,
    );
    for (const s of OVERALL_STATUSES) {
      expect(screen.getByText(LABELS[s])).toBeVisible();
    }
    expect(container.querySelectorAll('.ui-overall__icon')).toHaveLength(5);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[NFR-022] ZoneLabel shows the value with the zone name', async () => {
    const { container } = render(<ZoneLabel value="10:00" zone="Dublin time" dateTime="10:00" />);
    expect(container.textContent).toBe('10:00 (Dublin time)');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[NFR-022] Stepper marks the current step, is keyboard operable and axe-clean', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    const { container } = render(
      <Stepper steps={STEPS} current={2} label="Trip steps" onSelect={onSelect} />,
    );
    const buttons = screen.getAllByRole('button');
    expect(buttons[2]).toHaveAttribute('aria-current', 'step');
    expect(buttons[3]).toBeDisabled();
    expect(screen.getByText('Upcoming')).toBeVisible();

    await user.tab();
    expect(buttons[0]).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(buttons[1]).toHaveFocus();
    await user.keyboard('{End}');
    expect(buttons[2]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(buttons[0]).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith(0);
    expect(await axe(container)).toHaveNoViolations();
  });
});
