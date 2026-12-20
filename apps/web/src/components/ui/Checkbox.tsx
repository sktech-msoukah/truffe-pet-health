import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { describedBy } from './describe.ts';

export interface CheckboxProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'children'
> {
  /** Label content; may contain links (e.g. terms). */
  label: ReactNode;
  error?: ReactNode;
  hint?: ReactNode;
  requiredMarker?: ReactNode;
}

/** Checkbox [T008] [FR-001] [NFR-022]: error state, required marker, 44 px hit area. */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { label, error, hint, requiredMarker, id, className, ...rest },
  ref,
) {
  const auto = useId();
  const inputId = id ?? `cb-${auto}`;
  const hintId = hint ? `${inputId}-hint` : null;
  const errorId = error ? `${inputId}-error` : null;
  return (
    <div
      className={['ui-check', error ? 'ui-check--error' : '', className].filter(Boolean).join(' ')}
    >
      <div className="ui-check__row">
        <input
          {...rest}
          ref={ref}
          id={inputId}
          type="checkbox"
          className="ui-check__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(rest['aria-describedby'], hintId, errorId)}
        />
        <label htmlFor={inputId} className="ui-check__label">
          {label}
          {requiredMarker ? (
            <span className="ui-field__required" aria-hidden="true">
              {' '}
              {requiredMarker}
            </span>
          ) : null}
        </label>
      </div>
      {hint ? (
        <p id={hintId ?? undefined} className="ui-field__hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId ?? undefined} className="ui-field__error">
          {error}
        </p>
      ) : null}
    </div>
  );
});
