import type { ReactElement, ReactNode } from 'react';

export interface Disc1FooterProps {
  /** Accessible name of the landmark (translated by the caller). */
  label: string;
  /** The catalogue text (DISC-1), passed in by the caller. */
  children: ReactNode;
  className?: string;
}

/** Disc1Footer [T009] [FR-031] [US-014] [CL-05]: `<aside>` carrying the DISC-1 disclaimer text. */
export function Disc1Footer({ label, children, className }: Disc1FooterProps): ReactElement {
  return (
    <aside aria-label={label} className={['ui-disc1', className].filter(Boolean).join(' ')}>
      {children}
    </aside>
  );
}
