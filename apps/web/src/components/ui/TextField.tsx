import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { describedBy } from './describe.ts';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'children'> {
  label: ReactNode;
  hint?: ReactNode;
  /** Error text; its presence sets `aria-invalid` and links it with `aria-describedby`. */
  error?: ReactNode;
  /** Visible marker for required fields (e.g. "*"); the input also gets `required`. */
  requiredMarker?: ReactNode;
  /** Extra content after the input inside the control row (used by PasswordField). */
  trailing?: ReactNode;
}

/** TextField [T008] [FR-002] [NFR-022]: label, hint and error wired with aria-describedby. */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { label, hint, error, requiredMarker, trailing, id, className, ...rest },
  ref,
) {
  const auto = useId();
  const inputId = id ?? `tf-${auto}`;
  const hintId = hint ? `${inputId}-hint` : null;
  const errorId = error ? `${inputId}-error` : null;
  return (
    <div
      className={['ui-field', error ? 'ui-field--error' : '', className].filter(Boolean).join(' ')}
    >
      <label htmlFor={inputId} className="ui-field__label">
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
        <input
          {...rest}
          ref={ref}
          id={inputId}
          className="ui-input"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(rest['aria-describedby'], hintId, errorId)}
        />
        {trailing}
      </div>
      {error ? (
        <p id={errorId ?? undefined} className="ui-field__error">
          {error}
        </p>
      ) : null}
    </div>
  );
});
