// Import entry point (link) that is disabled with its reason while the allowance blocks new imports
// [US-050] [US-067] [FR-148] [FR-149] (CL-06). Never blocks while the allowance is loading or unavailable (the server decides).
import { useId, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/index.ts';
import '../../styles/imports.css';
import { useAllowanceGate } from './useAllowanceGate.ts';

export interface ImportEntryProps {
  to: string;
  className: string;
  children: ReactNode;
}

export function ImportEntry({ to, className, children }: ImportEntryProps): ReactElement {
  const { reason } = useAllowanceGate();
  const reasonId = useId();
  if (!reason) {
    return (
      <Link to={to} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <span className="imports-entry--disabled">
      <Button variant="secondary" aria-disabled="true" aria-describedby={reasonId}>
        {children}
      </Button>
      <span id={reasonId} className="imports-entry__reason">
        {reason}
      </span>
    </span>
  );
}
