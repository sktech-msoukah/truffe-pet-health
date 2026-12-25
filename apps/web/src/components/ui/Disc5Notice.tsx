import type { ReactElement, ReactNode } from 'react';

export interface Disc5NoticeProps {
  /** Accessible name of the landmark (translated by the caller). */
  label: string;
  /** The catalogue text (DISC-5), passed in by the caller. */
  children: ReactNode;
  className?: string;
}

/** Disc5Notice [T008] [FR-073] [NFR-022]: `<aside>` with the DISC-5 dosage notice; place it next to every dosage. */
export function Disc5Notice({ label, children, className }: Disc5NoticeProps): ReactElement {
  return (
    <aside aria-label={label} className={['ui-disc5', className].filter(Boolean).join(' ')}>
      <svg className="ui-disc5__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5h.01" />
      </svg>
      <div className="ui-disc5__text">{children}</div>
    </aside>
  );
}
