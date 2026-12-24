import type { ReactElement } from 'react';

export const REMINDER_CATEGORIES = [
  'vaccination',
  'antiparasitic',
  'medication',
  'appointment',
  'travel',
  'weight',
  'other',
] as const;

export type ReminderCategory = (typeof REMINDER_CATEGORIES)[number];

export interface CategoryIconProps {
  category: ReminderCategory;
  /** Translated category label: always rendered, so the icon never stands alone. */
  label: string;
  /** Keep the label for assistive technology only (e.g. a tight grid); it stays in the DOM. */
  labelHidden?: boolean;
  className?: string;
}

/** 24x24 stroke paths, one distinct silhouette per category. */
const PATHS: Record<ReminderCategory, string> = {
  // syringe
  vaccination: 'M18 2l4 4M15 5l4 4M7 13l8-8 4 4-8 8H7zM3 21l4-4M10 10l2 2',
  // bug
  antiparasitic:
    'M12 8a4 4 0 0 1 4 4v3a4 4 0 0 1-8 0v-3a4 4 0 0 1 4-4zM9 5l1.5 2M15 5l-1.5 2M4 12h4M16 12h4M5 19l3-2M19 19l-3-2',
  // pill
  medication: 'M10.5 20.5a5 5 0 0 1-7-7l10-10a5 5 0 0 1 7 7zM8.5 8.5l7 7',
  // calendar
  appointment: 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  // plane
  travel: 'M2 16l20-6-20-6 4 6-4 6zM6 10h8',
  // scale
  weight: 'M5 21h14l-2-12H7zM9 9a3 3 0 0 1 6 0M12 9l2-3',
  // tag
  other: 'M3 12V3h9l9 9-9 9zM8 8h.01',
};

/** CategoryIcon [T008] [FR-084] [NFR-022]: category glyph + visible text label (never colour or icon alone). */
export function CategoryIcon({
  category,
  label,
  labelHidden = false,
  className,
}: CategoryIconProps): ReactElement {
  return (
    <span
      className={['ui-category', `ui-category--${category}`, className].filter(Boolean).join(' ')}
      data-category={category}
    >
      <svg className="ui-category__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={PATHS[category]} />
      </svg>
      <span className={labelHidden ? 'visually-hidden' : 'ui-category__label'}>{label}</span>
    </span>
  );
}
