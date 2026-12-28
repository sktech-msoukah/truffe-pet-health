import { forwardRef, useId, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { describedBy } from './describe.ts';

/** Length in Unicode code points: a surrogate pair (an emoji) counts as 1. */
export function codePointLength(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

export interface TextAreaWithCounterProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value' | 'onChange' | 'maxLength' | 'children'
> {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** Maximum number of code points. Typing past it is allowed and shows `overLimitMessage`. */
  limit: number;
  /** Translated counter text, e.g. (n, max) => `${n} / ${max}`. */
  formatCounter: (count: number, limit: number) => string;
  /** Translated error shown (text, not colour only) when the count exceeds the limit. */
  overLimitMessage: string;
  hint?: ReactNode;
  /** Extra error from the caller (e.g. required); the over-limit message wins when both apply. */
  error?: ReactNode;
  requiredMarker?: ReactNode;
}

/**
 * TextAreaWithCounter [T009] [FR-211] [NFR-022]: label, hint, live code-point counter and error
 * linked through `aria-describedby`; `aria-invalid` and a warning icon + text when over the limit.
 */
export const TextAreaWithCounter = forwardRef<HTMLTextAreaElement, TextAreaWithCounterProps>(
  function TextAreaWithCounter(
    {
      label,
      value,
      onChange,
      limit,
      formatCounter,
      overLimitMessage,
      hint,
      error,
      requiredMarker,
      id,
      className,
      rows = 5,
      ...rest
    },
    ref,
  ) {
    const auto = useId();
    const fieldId = id ?? `ta-${auto}`;
    const count = codePointLength(value);
    const over = count > limit;
    const message = over ? overLimitMessage : error;
    const hintId = hint ? `${fieldId}-hint` : null;
    const counterId = `${fieldId}-counter`;
    const errorId = message ? `${fieldId}-error` : null;
    return (
      <div
        className={['ui-field', message ? 'ui-field--error' : '', className]
          .filter(Boolean)
          .join(' ')}
      >
        <label htmlFor={fieldId} className="ui-field__label">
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
        <textarea
          {...rest}
          ref={ref}
          id={fieldId}
          rows={rows}
          className="ui-input ui-textarea"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={message ? true : undefined}
          aria-describedby={describedBy(rest['aria-describedby'], hintId, counterId, errorId)}
        />
        <p id={counterId} className="ui-counter" data-over={over || undefined}>
          {formatCounter(count, limit)}
        </p>
        {message ? (
          <p id={errorId ?? undefined} className="ui-field__error" role="alert">
            {message}
          </p>
        ) : null}
      </div>
    );
  },
);
