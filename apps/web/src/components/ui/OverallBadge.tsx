import type { ReactElement } from 'react';

export const OVERALL_STATUSES = [
  'pass',
  'action_needed',
  'fail',
  'cannot_determine',
  'not_covered',
] as const;

export type OverallStatus = (typeof OVERALL_STATUSES)[number];

export interface OverallBadgeProps {
  status: OverallStatus;
  /** Translated FR-163 wording: always rendered, so the badge never relies on colour or icon alone. */
  label: string;
  className?: string;
}

/** 24x24 stroke paths, one distinct silhouette per overall status. */
const PATHS: Record<OverallStatus, string> = {
  // check in circle
  pass: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  // triangle with exclamation
  action_needed: 'M12 3l10 18H2zM12 10v5M12 18h.01',
  // cross in circle
  fail: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6',
  // question mark in circle
  cannot_determine:
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01',
  // dashed square
  not_covered: 'M5 5h14v14H5zM9 12h6',
};

/** OverallBadge [T009] [FR-163] [NFR-022]: overall travel result, glyph + visible text. */
export function OverallBadge({ status, label, className }: OverallBadgeProps): ReactElement {
  return (
    <span
      className={['ui-overall', `ui-overall--${status}`, className].filter(Boolean).join(' ')}
      data-status={status}
    >
      <svg className="ui-overall__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={PATHS[status]} />
      </svg>
      <span className="ui-overall__label">{label}</span>
    </span>
  );
}
