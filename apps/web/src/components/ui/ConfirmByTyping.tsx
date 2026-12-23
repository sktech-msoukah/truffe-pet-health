import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { Button } from './Button.tsx';
import { describedBy } from './describe.ts';

export interface ConfirmByTypingProps {
  /** Label of the input (e.g. "Type the pet's name to confirm"). */
  label: ReactNode;
  hint?: ReactNode;
  /** Exact text that must be typed (case and spaces matter). */
  expected: string;
  confirmLabel: ReactNode;
  onConfirm: () => void;
  /** Announced (polite) when the input starts to match / stops matching. */
  matchStatus: string;
  mismatchStatus: string;
  loading?: boolean;
  loadingLabel?: string;
  className?: string;
}

/** ConfirmByTyping [T007] [FR-055] [NFR-022]: the confirm action stays disabled until the input equals `expected`. */
export function ConfirmByTyping({
  label,
  hint,
  expected,
  confirmLabel,
  onConfirm,
  matchStatus,
  mismatchStatus,
  loading = false,
  loadingLabel,
  className,
}: ConfirmByTypingProps): ReactElement {
  const auto = useId();
  const [typed, setTyped] = useState('');
  const matches = expected !== '' && typed === expected;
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
        disabled={!matches}
        loading={loading}
        {...(loadingLabel ? { loadingLabel } : {})}
        onClick={onConfirm}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}
