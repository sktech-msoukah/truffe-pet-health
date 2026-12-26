import type { ReactElement } from 'react';

export const BADGE_STATUSES = [
  'upcoming',
  'due',
  'overdue',
  'done',
  'skipped',
  'active',
  'ended',
] as const;

export type BadgeStatus = (typeof BADGE_STATUSES)[number];

export interface StatusBadgeProps {
  status: BadgeStatus;
  /** Translated status label: always rendered, so the badge never relies on colour or icon alone. */
  label: string;
  className?: string;
}

/** 24x24 stroke paths, one distinct silhouette per status. */
const PATHS: Record<BadgeStatus, string> = {
  // clock
  upcoming: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  // bell
  due: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  // triangle with exclamation
  overdue: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  // check in circle
  done: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  // slash in circle
  skipped: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12',
  // dot in circle
  active: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  // square
  ended: 'M5 5h14v14H5z',
};

/** StatusBadge [T008] [FR-066] [FR-078] [NFR-022]: status glyph + visible text label (never colour alone). */
export function StatusBadge({ status, label, className }: StatusBadgeProps): ReactElement {
  return (
    <span
      className={['ui-status', `ui-status--${status}`, className].filter(Boolean).join(' ')}
      data-status={status}
    >
      <svg className="ui-status__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={PATHS[status]} />
      </svg>
      <span className="ui-status__label">{label}</span>
    </span>
  );
}
