import { forwardRef, useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { describedBy } from './describe.ts';

export interface SwitchProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children' | 'role' | 'onChange' | 'type'
> {
  label: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  hint?: ReactNode;
}

/** Switch [T009] [FR-017] [NFR-022]: `role="switch"` button, `aria-checked`, 44 px target, state shown by position and text mark. */
export const Switch = forwardRef<HTMLButtonElement, SwitchProps>(function Switch(
  { label, checked, onCheckedChange, hint, id, className, ...rest },
  ref,
) {
  const auto = useId();
  const switchId = id ?? `sw-${auto}`;
  const hintId = hint ? `${switchId}-hint` : null;
  return (
    <div className={['ui-switch', className].filter(Boolean).join(' ')}>
      <div className="ui-switch__row">
        <button
          {...rest}
          ref={ref}
          id={switchId}
          type="button"
          role="switch"
          aria-checked={checked}
          aria-describedby={describedBy(rest['aria-describedby'], hintId)}
          className="ui-switch__control"
          onClick={() => onCheckedChange(!checked)}
        >
          <span className="ui-switch__thumb" aria-hidden="true" />
        </button>
        <label htmlFor={switchId} className="ui-switch__label">
          {label}
        </label>
      </div>
      {hint ? (
        <p id={hintId ?? undefined} className="ui-field__hint">
          {hint}
        </p>
      ) : null}
    </div>
  );
});
