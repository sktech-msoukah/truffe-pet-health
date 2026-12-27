import type { ReactElement } from 'react';

export interface CheckToggleProps {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  /** Translated label, e.g. "I checked this value". Always visible. */
  label: string;
  disabled?: boolean;
  /** Optional id of an element that describes the toggle (e.g. the field name). */
  describedBy?: string;
  className?: string;
}

/**
 * CheckToggle [T007] [FR-138] [NFR-022]: "I checked this value" toggle button. `aria-pressed`,
 * 44 px target, check mark + text for the pressed state (not colour alone).
 */
export function CheckToggle({
  pressed,
  onPressedChange,
  label,
  disabled = false,
  describedBy,
  className,
}: CheckToggleProps): ReactElement {
  return (
    <button
      type="button"
      className={['ui-check-toggle', className].filter(Boolean).join(' ')}
      aria-pressed={pressed}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => {
        onPressedChange(!pressed);
      }}
    >
      <span className="ui-check-toggle__box" aria-hidden="true">
        {pressed ? (
          <svg viewBox="0 0 24 24" focusable="false" className="ui-check-toggle__icon">
            <path d="M5 13l4 4L19 7" />
          </svg>
        ) : null}
      </span>
      <span className="ui-check-toggle__text">{label}</span>
    </button>
  );
}
