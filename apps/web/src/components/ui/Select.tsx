import { forwardRef, useId, type ReactNode, type SelectHTMLAttributes } from 'react';
import { describedBy } from './describe.ts';

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'children'> {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  requiredMarker?: ReactNode;
  /** `<option>` / `<optgroup>` elements. */
  children: ReactNode;
}

/** Select [T009] [FR-016] [NFR-022]: native select with label, hint and error wired with aria-describedby. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { label, hint, error, requiredMarker, id, className, children, ...rest },
  ref,
) {
  const auto = useId();
  const selectId = id ?? `sel-${auto}`;
  const hintId = hint ? `${selectId}-hint` : null;
  const errorId = error ? `${selectId}-error` : null;
  return (
    <div
      className={['ui-field', error ? 'ui-field--error' : '', className].filter(Boolean).join(' ')}
    >
      <label htmlFor={selectId} className="ui-field__label">
        {label}
        {requiredMarker ? (
          <span className="ui-field__required" aria-hidden="true">
            {' '}
            {requiredMarker}
          </span>
        ) : null}
      </label>
      {hint ? (
        <p id={hintId ?? undefined} className="ui-field__hint">
          {hint}
        </p>
      ) : null}
      <div className="ui-field__control">
        <select
          {...rest}
          ref={ref}
          id={selectId}
          className="ui-input ui-select"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(rest['aria-describedby'], hintId, errorId)}
        >
          {children}
        </select>
      </div>
      {error ? (
        <p id={errorId ?? undefined} className="ui-field__error">
          {error}
        </p>
      ) : null}
    </div>
  );
});
