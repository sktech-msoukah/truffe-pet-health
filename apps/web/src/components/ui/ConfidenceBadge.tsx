import type { ReactElement } from 'react';

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ConfidenceBadgeProps {
  level: ConfidenceLevel;
  /** Translated text (e.g. "High confidence"), always rendered next to the icon. */
  label: string;
  className?: string;
}

const PATHS: Record<ConfidenceLevel, string> = {
  high: 'M5 13l4 4L19 7',
  medium: 'M5 12h14',
  low: 'M12 8v5M12 17h.01',
};

/**
 * ConfidenceBadge [T007] [FR-130] [NFR-022]: icon + text, the colour is only a hint
 * (`data-level`). High = check, medium = dash, low = exclamation.
 */
export function ConfidenceBadge({ level, label, className }: ConfidenceBadgeProps): ReactElement {
  return (
    <span className={['ui-confidence', className].filter(Boolean).join(' ')} data-level={level}>
      <svg className="ui-confidence__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={PATHS[level]} />
      </svg>
      <span className="ui-confidence__text">{label}</span>
    </span>
  );
}
