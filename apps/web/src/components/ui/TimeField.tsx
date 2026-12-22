import { forwardRef } from 'react';
import { TextField, type TextFieldProps } from './TextField.tsx';

export type TimeFieldProps = Omit<TextFieldProps, 'type' | 'inputMode' | 'pattern' | 'maxLength'>;

/** HH:mm, 24 h clock. */
export const TIME_PATTERN = '([01][0-9]|2[0-3]):[0-5][0-9]';

/** TimeField [T009] [FR-017] [NFR-022]: `HH:mm` text input with numeric keypad and an error slot (via `error`). */
export const TimeField = forwardRef<HTMLInputElement, TimeFieldProps>(function TimeField(
  { placeholder = 'HH:mm', autoComplete = 'off', ...rest },
  ref,
) {
  return (
    <TextField
      {...rest}
      ref={ref}
      type="text"
      inputMode="numeric"
      pattern={TIME_PATTERN}
      maxLength={5}
      placeholder={placeholder}
      autoComplete={autoComplete}
    />
  );
});
