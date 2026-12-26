import type { ReactElement } from 'react';

export interface UsageMeterProps {
  /** Translated name of the meter (e.g. "Storage used"). */
  label: string;
  used: number;
  max: number;
  /** Translated value text, always shown (e.g. "12 of 50 documents"): never colour alone. */
  valueText: string;
  /** Optional translated state text (e.g. "Almost full"), shown next to the value. */
  stateText?: string;
  className?: string;
}

/** Fill level used for the colour only; the text always carries the information. */
export function usageLevel(used: number, max: number): 'ok' | 'high' | 'full' {
  if (max <= 0 || used >= max) return 'full';
  return used / max >= 0.8 ? 'high' : 'ok';
}

/**
 * UsageMeter [T007] [FR-116] [FR-120] [NFR-022]: native `<meter>` (no inline style) plus visible
 * value text. The level is also exposed as a `data-level` hook and as optional state text.
 */
export function UsageMeter({
  label,
  used,
  max,
  valueText,
  stateText,
  className,
}: UsageMeterProps): ReactElement {
  const safeMax = max > 0 ? max : 1;
  const value = Math.min(Math.max(used, 0), safeMax);
  return (
    <div
      className={['ui-usage', className].filter(Boolean).join(' ')}
      data-level={usageLevel(used, max)}
    >
      <div className="ui-usage__text">
        <span className="ui-usage__label">{label}</span>
        <span className="ui-usage__value">{valueText}</span>
        {stateText ? <span className="ui-usage__state">{stateText}</span> : null}
      </div>
      <meter
        className="ui-usage__meter"
        min={0}
        max={safeMax}
        value={value}
        aria-label={label}
        aria-valuetext={valueText}
      />
    </div>
  );
}
