import type { ReactElement } from 'react';

export const ZOOM_STEPS = [100, 150, 200, 300] as const;
export type ZoomStep = (typeof ZOOM_STEPS)[number];

/** CSS class applied to the zoomed content (no inline style): `ui-zoom--150`. */
export function zoomClass(zoom: ZoomStep): string {
  return `ui-zoom--${String(zoom)}`;
}

export interface ZoomControlsProps {
  zoom: ZoomStep;
  onZoomChange: (zoom: ZoomStep) => void;
  /** Translated labels. */
  groupLabel: string;
  zoomInLabel: string;
  zoomOutLabel: string;
  resetLabel: string;
  /** Translated current level, e.g. "150 %". */
  levelText: string;
  /** Translated key hint, e.g. "Keys: + - 0". */
  keyHint?: string;
  disabled?: boolean;
}

/**
 * ZoomControls [T007] [FR-118] [NFR-022]: zoom out / reset / zoom in buttons (>= 44 px) over the
 * steps 100/150/200/300 %, with the current level as text. The page wires the `+`, `-` and `0`
 * keys (hinted through `aria-keyshortcuts` and the visible hint).
 */
export function ZoomControls({
  zoom,
  onZoomChange,
  groupLabel,
  zoomInLabel,
  zoomOutLabel,
  resetLabel,
  levelText,
  keyHint,
  disabled = false,
}: ZoomControlsProps): ReactElement {
  const index = ZOOM_STEPS.indexOf(zoom);
  const out = ZOOM_STEPS[Math.max(index - 1, 0)] ?? ZOOM_STEPS[0];
  // At a limit the button stays focusable with aria-disabled (a `disabled` button that has the focus drops it to the
  // body, WCAG 2.4.3). The whole control is `disabled` only when the host says so.
  const atMin = index <= 0;
  const atMax = index >= ZOOM_STEPS.length - 1;
  const atReset = zoom === 100;
  const into = ZOOM_STEPS[Math.min(index + 1, ZOOM_STEPS.length - 1)] ?? ZOOM_STEPS[0];
  return (
    <div role="group" aria-label={groupLabel} className="ui-zoom-controls">
      <button
        type="button"
        className="ui-zoom-controls__button"
        aria-keyshortcuts="-"
        disabled={disabled}
        aria-disabled={atMin || undefined}
        onClick={() => {
          if (!atMin) onZoomChange(out);
        }}
      >
        {zoomOutLabel}
      </button>
      <button
        type="button"
        className="ui-zoom-controls__button"
        aria-keyshortcuts="0"
        disabled={disabled}
        aria-disabled={atReset || undefined}
        onClick={() => {
          if (!atReset) onZoomChange(100);
        }}
      >
        {resetLabel}
      </button>
      <button
        type="button"
        className="ui-zoom-controls__button"
        aria-keyshortcuts="+"
        disabled={disabled}
        aria-disabled={atMax || undefined}
        onClick={() => {
          if (!atMax) onZoomChange(into);
        }}
      >
        {zoomInLabel}
      </button>
      <span className="ui-zoom-controls__level" role="status" aria-live="polite">
        {levelText}
      </span>
      {keyHint ? <span className="ui-zoom-controls__hint">{keyHint}</span> : null}
    </div>
  );
}
