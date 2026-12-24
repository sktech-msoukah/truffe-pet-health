import type { ReactElement } from 'react';

export const PET_COLOUR_COUNT = 8;

export interface PetColourDotProps {
  /** Zero-based colour index from the API; cycles after 8 (OQ-10). */
  index: number;
  /** Pet name: gives the dot an accessible name. Omit only when the name is printed next to it. */
  label?: string;
  className?: string;
}

/** Palette slot 1..8 for any integer index (cycles; negative and NaN fall back to slot 1). */
export function petColourSlot(index: number): number {
  if (!Number.isFinite(index)) return 1;
  return (((Math.trunc(index) % PET_COLOUR_COUNT) + PET_COLOUR_COUNT) % PET_COLOUR_COUNT) + 1;
}

/** One distinct outline per slot so colour is never the only signal (WCAG 1.4.1). */
const SHAPES: readonly ReactElement[] = [
  <circle key="1" cx="12" cy="12" r="9" />,
  <rect key="2" x="3.5" y="3.5" width="17" height="17" />,
  <path key="3" d="M12 2.5l10 18H2z" />,
  <path key="4" d="M12 2l10 10-10 10L2 12z" />,
  <path key="5" d="M12 2l3 7 7.5.6-5.7 5 1.8 7.4L12 18l-6.6 4 1.8-7.4-5.7-5L9 9z" />,
  <path key="6" d="M8 2.5h8l5.5 9.5-5.5 9.5H8L2.5 12z" />,
  <path key="7" d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z" />,
  <path key="8" d="M12 2l10 7.5-4 12H6l-4-12z" />,
];

/**
 * PetColourDot [T008] [FR-084] [NFR-022]: pet colour from 8 palette tokens (>= 3:1 on the surface)
 * with a slot-specific shape. Colour comes from a class, never an inline style.
 */
export function PetColourDot({ index, label, className }: PetColourDotProps): ReactElement {
  const slot = petColourSlot(index);
  const decorative = !label;
  return (
    <span
      className={['ui-pet-dot', `ui-pet-dot--${slot}`, className].filter(Boolean).join(' ')}
      data-slot={slot}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <svg className="ui-pet-dot__svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        {SHAPES[slot - 1]}
      </svg>
    </span>
  );
}
