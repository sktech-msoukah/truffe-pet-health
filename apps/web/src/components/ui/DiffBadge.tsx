import type { ReactElement } from 'react';

export type DiffResult = 'passed' | 'failed' | 'differs';

export interface DiffBadgeProps {
  result: DiffResult;
  /** Translated label: always rendered, so the badge never relies on colour or glyph alone. */
  label: string;
  className?: string;
}

const PATHS: Record<DiffResult, string> = {
  // check in circle
  passed: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  // cross in circle
  failed: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6',
  // not-equal sign
  differs: 'M5 9h14M5 15h14M16 5L8 19',
};

/** DiffBadge [T011] [FR-154] [NFR-022]: reference-case outcome (passed / failed / differs) as glyph + text. */
export function DiffBadge({ result, label, className }: DiffBadgeProps): ReactElement {
  return (
    <span
      className={['ui-diff', `ui-diff--${result}`, className].filter(Boolean).join(' ')}
      data-result={result}
    >
      <svg className="ui-diff__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d={PATHS[result]} />
      </svg>
      <span className="ui-diff__label">{label}</span>
    </span>
  );
}
