import type { ReactElement } from 'react';

export interface ZoneLabelProps {
  /** Formatted date and time, e.g. "10:00". */
  value: string;
  /** Translated zone name, e.g. "Dublin time". */
  zone: string;
  /** Optional machine-readable ISO value for the `<time>` element. */
  dateTime?: string;
  className?: string;
}

/** ZoneLabel [T009] [NFR-022]: a date/time followed by its zone name, e.g. "10:00 (Dublin time)". */
export function ZoneLabel({ value, zone, dateTime, className }: ZoneLabelProps): ReactElement {
  return (
    <span className={['ui-zone', className].filter(Boolean).join(' ')}>
      <time className="ui-zone__value" dateTime={dateTime}>
        {value}
      </time>
      {' '}
      <span className="ui-zone__name">({zone})</span>
    </span>
  );
}
