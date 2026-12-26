import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import {
  BADGE_STATUSES,
  ConditionBadge,
  Disc5Notice,
  FilterChips,
  Skeleton,
  StatusBadge,
  WeekHeading,
} from './index.ts';

describe('005 design-system additions', () => {
  it('[FR-066] [NFR-022] StatusBadge shows an icon and a text label for every status', async () => {
    const { container } = render(
      <ul>
        {BADGE_STATUSES.map((s) => (
          <li key={s}>
            <StatusBadge status={s} label={`Label ${s}`} />
          </li>
        ))}
      </ul>,
    );
    for (const s of BADGE_STATUSES) expect(screen.getByText(`Label ${s}`)).toBeVisible();
    expect(container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(
      BADGE_STATUSES.length,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-042] [NFR-022] ConditionBadge renders prefix and user text', async () => {
    const { container } = render(
      <ConditionBadge prefix="Active allergy">Penicillin</ConditionBadge>,
    );
    expect(container).toHaveTextContent('Active allergy: Penicillin');
    expect(screen.getByText('Penicillin')).toHaveAttribute('translate', 'no');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-073] [NFR-022] FilterChips toggles with aria-pressed', async () => {
    const onToggle = vi.fn();
    const { container } = render(
      <FilterChips
        label="Filter"
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' },
        ]}
        selected={['a']}
        onToggle={onToggle}
      />,
    );
    expect(screen.getByRole('button', { name: 'Alpha' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Beta' })).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect(onToggle).toHaveBeenCalledWith('b');
    expect(screen.getByRole('group', { name: 'Filter' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-080] [NFR-022] WeekHeading is a heading with the range', async () => {
    const { container } = render(
      <WeekHeading prefix="Week of" range="12 – 18 Jan" startIso="2026-01-12" level={2} />,
    );
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/Week of 12 – 18 Jan/);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[FR-078] [NFR-022] Disc5Notice is a named complementary landmark', async () => {
    const { container } = render(<Disc5Notice label="Dosage notice">Ask your vet.</Disc5Notice>);
    expect(screen.getByRole('complementary', { name: 'Dosage notice' })).toHaveTextContent(
      'Ask your vet.',
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it('[NFR-002] [NFR-022] Skeleton announces once and reserves blocks', async () => {
    const { container } = render(<Skeleton size="list" label="Loading" />);
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelectorAll('.ui-skeleton__block')).toHaveLength(3);
    expect(await axe(container)).toHaveNoViolations();
  });
});
