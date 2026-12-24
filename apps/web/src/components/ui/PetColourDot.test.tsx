import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { PetColourDot, petColourSlot } from './PetColourDot.tsx';

describe('PetColourDot', () => {
  it('[FR-084] [OQ-10] maps the index to 8 slots and cycles after 8', () => {
    expect(petColourSlot(0)).toBe(1);
    expect(petColourSlot(7)).toBe(8);
    expect(petColourSlot(8)).toBe(1);
    expect(petColourSlot(-1)).toBe(8);
    expect(petColourSlot(Number.NaN)).toBe(1);
  });

  it('[FR-084] [NFR-022] each slot has a colour class and a distinct shape (not colour only)', () => {
    const shapes = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      const { container, unmount } = render(<PetColourDot index={i} label={`Pet ${i}`} />);
      expect(container.firstElementChild).toHaveClass(`ui-pet-dot--${i + 1}`);
      expect(container.firstElementChild).not.toHaveAttribute('style');
      shapes.add(container.querySelector('svg')!.innerHTML);
      unmount();
    }
    expect(shapes.size).toBe(8);
  });

  it('[NFR-022] is named when a label is given and hidden when decorative', () => {
    const { rerender } = render(<PetColourDot index={2} label="Rex" />);
    expect(screen.getByRole('img', { name: 'Rex' })).toBeInTheDocument();
    rerender(<PetColourDot index={2} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('[NFR-022] has no axe violations', async () => {
    const { container } = render(
      <p>
        <PetColourDot index={0} label="Rex" /> <PetColourDot index={9} />
        Misty
      </p>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });
});
