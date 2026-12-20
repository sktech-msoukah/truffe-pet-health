import { forwardRef, useState } from 'react';
import { TextField, type TextFieldProps } from './TextField.tsx';

export interface PasswordFieldProps extends Omit<
  TextFieldProps,
  'type' | 'trailing' | 'autoComplete'
> {
  autoComplete: 'current-password' | 'new-password';
  /** Accessible names of the toggle, already translated. */
  showLabel: string;
  hideLabel: string;
}

/** PasswordField [T008] [FR-002]: show/hide toggle (aria-pressed, accessible name), correct autocomplete. */
export const PasswordField = forwardRef<HTMLInputElement, PasswordFieldProps>(
  function PasswordField({ showLabel, hideLabel, ...rest }, ref) {
    const [visible, setVisible] = useState(false);
    return (
      <TextField
        {...rest}
        ref={ref}
        type={visible ? 'text' : 'password'}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        trailing={
          <button
            type="button"
            className="ui-input-toggle"
            aria-pressed={visible}
            aria-label={visible ? hideLabel : showLabel}
            onClick={() => setVisible((v) => !v)}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
              <path
                d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="2" />
              {visible ? (
                <path d="M3 21 21 3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              ) : null}
            </svg>
          </button>
        }
      />
    );
  },
);
