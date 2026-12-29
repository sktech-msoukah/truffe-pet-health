import { useId, type ReactElement, type ReactNode } from 'react';

export type DisclaimerHeadingLevel = 2 | 3 | 4 | 5 | 6;

export interface DisclaimerBoxProps {
  /** Visible heading, also the accessible name of the landmark (translated by the caller). */
  heading: string;
  /** Heading level, chosen by the caller to fit the page outline (default 2). */
  headingLevel?: DisclaimerHeadingLevel;
  /** The catalogue text (DISC-4), passed in by the caller. */
  children: ReactNode;
  className?: string;
}

/** DisclaimerBox [T011] [FR-154] [NFR-022]: `<aside>` block for the DISC-4 disclaimer with a leveled heading. */
export function DisclaimerBox({
  heading,
  headingLevel = 2,
  children,
  className,
}: DisclaimerBoxProps): ReactElement {
  const headingId = useId();
  const Heading = `h${headingLevel}` as const;
  return (
    <aside
      aria-labelledby={headingId}
      className={['ui-disclaimer', className].filter(Boolean).join(' ')}
    >
      <svg className="ui-disclaimer__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5h.01" />
      </svg>
      <div className="ui-disclaimer__body">
        <Heading id={headingId} className="ui-disclaimer__heading">
          {heading}
        </Heading>
        <div className="ui-disclaimer__text">{children}</div>
      </div>
    </aside>
  );
}
