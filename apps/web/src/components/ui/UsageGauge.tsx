import type { ReactElement } from 'react';

export interface UsageGaugeProps {
  /** Translated name of the gauge (e.g. "AI spending this month"). */
  label: string;
  value: number;
  max: number;
  /** Translated value text, always shown, e.g. "USD 0.12 of 0.20 (60 %)". */
  valueText: string;
  /** Translated text shown from `warnAt` upwards (e.g. "Close to the limit"): not colour only. */
  warningText?: string;
  /** Translated text shown when value >= max (e.g. "Limit reached"). */
  fullText?: string;
  /** Fraction of max at which the warning state starts (default 0.8). */
  warnAt?: number;
  className?: string;
}

/**
 * UsageGauge [T009] [FR-148] [FR-149] [NFR-022]: native `<meter>` (no inline style) styled by the
 * shared `.ui-usage` rules, with a configurable warning threshold. The value text is always
 * visible and the warning and full states add text, so the state is never colour only.
 */
export function UsageGauge({
  label,
  value,
  max,
  valueText,
  warningText,
  fullText,
  warnAt = 0.8,
  className,
}: UsageGaugeProps): ReactElement {
  const safeMax = max > 0 ? max : 1;
  const clamped = Math.min(Math.max(value, 0), safeMax);
  const full = max <= 0 || value >= max;
  const warn = !full && value / max >= warnAt;
  const stateText = full ? fullText : warn ? warningText : undefined;
  return (
    <div
      className={['ui-usage', className].filter(Boolean).join(' ')}
      data-level={full ? 'full' : warn ? 'high' : 'ok'}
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
        value={clamped}
        aria-label={label}
        aria-valuetext={valueText}
      />
    </div>
  );
}
