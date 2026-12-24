import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { CategoryIcon, REMINDER_CATEGORIES } from './CategoryIcon.tsx';

describe('CategoryIcon', () => {
  it('[FR-084] [NFR-022] renders 7 distinct icons, each with its visible text label', () => {
    expect(REMINDER_CATEGORIES).toHaveLength(7);
    const paths = new Set<string>();
    for (const category of REMINDER_CATEGORIES) {
      const { container, unmount } = render(
        <CategoryIcon category={category} label={`L-${category}`} />,
      );
      expect(screen.getByText(`L-${category}`)).toBeVisible();
      const svg = container.querySelector('svg');
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      paths.add(container.querySelector('path')!.getAttribute('d')!);
      unmount();
    }
    expect(paths.size).toBe(7);
  });

  it('[NFR-022] labelHidden keeps the text for assistive technology', () => {
    render(<CategoryIcon category="travel" label="Voyage" labelHidden />);
    expect(screen.getByText('Voyage')).toHaveClass('visually-hidden');
  });

  it('[NFR-022] has no axe violations', async () => {
    const { container } = render(
      <ul>
        {REMINDER_CATEGORIES.map((c) => (
          <li key={c}>
            <CategoryIcon category={c} label={c} />
          </li>
        ))}
      </ul>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
