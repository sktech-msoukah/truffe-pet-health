import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from './Button.tsx';
import { describedBy } from './describe.ts';

export interface ConfirmByTypingProps {
  /** Label of the input (e.g. "Type the pet's name to confirm"). */
  label: ReactNode;
  hint?: ReactNode;
  /** Text that must be typed: compared after trim + Unicode NFC, case-sensitive (CL-12, as the server). */
  expected: string;
  confirmLabel: ReactNode;
  onConfirm: () => void;
  /** Announced (polite) when the input starts to match / stops matching. */
  matchStatus: string;
  mismatchStatus: string;
  /** Extra reason to keep the confirm action disabled (e.g. offline). */
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  className?: string;
}

const normalise = (value: string): string => value.trim().normalize('NFC');

/** ConfirmByTyping [T007] [FR-055] [NFR-022]: the confirm action stays disabled until the input equals `expected`. */
export function ConfirmByTyping({
  label,
  hint,
  expected,
  confirmLabel,
  onConfirm,
  matchStatus,
  mismatchStatus,
  disabled = false,
  loading = false,
  loadingLabel,
  className,
}: ConfirmByTypingProps): ReactElement {
  const auto = useId();
  const [typed, setTyped] = useState('');
  const matches = normalise(expected) !== '' && normalise(typed) === normalise(expected);
  const hintId = hint ? `${auto}-hint` : null;
  const status = typed === '' ? '' : matches ? matchStatus : mismatchStatus;
  return (
    <div className={['ui-confirm-typing', className].filter(Boolean).join(' ')}>
      <div className="ui-field">
        <label htmlFor={`${auto}-input`} className="ui-field__label">
          {label}
        </label>
        {hint ? (
          <p id={hintId ?? undefined} className="ui-field__hint">
            {hint}
          </p>
        ) : null}
        <input
          id={`${auto}-input`}
          type="text"
          className="ui-input"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={typed}
          aria-describedby={describedBy(hintId, `${auto}-status`)}
          onChange={(e) => setTyped(e.target.value)}
        />
        <p id={`${auto}-status`} role="status" className="ui-confirm-typing__status">
          {status}
        </p>
      </div>
      <Button
        variant="danger"
        disabled={!matches || disabled}
        loading={loading}
        {...(loadingLabel ? { loadingLabel } : {})}
        onClick={onConfirm}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}
