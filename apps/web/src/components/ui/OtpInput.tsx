import { forwardRef } from 'react';
import { TextField, type TextFieldProps } from './TextField.tsx';

export interface OtpInputProps extends Omit<
  TextFieldProps,
  'type' | 'inputMode' | 'autoComplete' | 'maxLength' | 'pattern' | 'onChange' | 'value'
> {
  value: string;
  onValueChange: (digits: string) => void;
  length?: number;
}

/** One-time code input [T008] [FR-004] [FR-009]: a single numeric field, SMS/e-mail autofill, digits only. */
export const OtpInput = forwardRef<HTMLInputElement, OtpInputProps>(function OtpInput(
  { value, onValueChange, length = 6, className, ...rest },
  ref,
) {
  return (
    <TextField
      {...rest}
      ref={ref}
      className={['ui-otp', className].filter(Boolean).join(' ')}
      type="text"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern={`[0-9]{${length}}`}
      maxLength={length}
      autoCapitalize="none"
      spellCheck={false}
      value={value}
      onChange={(e) => onValueChange(e.target.value.replace(/\D/g, '').slice(0, length))}
    />
  );
});
