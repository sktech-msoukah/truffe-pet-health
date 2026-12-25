import type { ElementType, ReactElement } from 'react';

export interface WeekHeadingProps {
  /** Translated, formatted range, e.g. "12 – 18 Jan 2026". */
  range: string;
  /** Optional translated prefix, e.g. "Week of". */
  prefix?: string;
  /** Heading level (default 3). */
  level?: 2 | 3 | 4;
  /** Machine-readable start of the week (ISO date) for the `<time>` element. */
  startIso?: string;
  className?: string;
}

/** WeekHeading [T008] [FR-080] [NFR-022]: heading that labels one ISO week group with its range. */
export function WeekHeading({
  range,
  prefix,
  level = 3,
  startIso,
  className,
}: WeekHeadingProps): ReactElement {
  const Tag: ElementType = `h${level}`;
  return (
    <Tag className={['ui-week', className].filter(Boolean).join(' ')}>
      {prefix ? <span className="ui-week__prefix">{prefix} </span> : null}
      {startIso ? <time dateTime={startIso}>{range}</time> : <span>{range}</span>}
    </Tag>
  );
}
