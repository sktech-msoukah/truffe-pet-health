// Week view [US-031] [FR-083] [FR-084]: Monday to Sunday, every item of the day listed.
import { type ReactElement } from 'react';
import { addLocalDays, daysOf, rangeOf } from '../dates.ts';
import { DayGrid, type DayGridProps } from './DayGrid.tsx';

export type WeekGridProps = Omit<DayGridProps, 'variant' | 'days' | 'pageTarget' | 'monthOf'> & {
  /** Any date of the week shown. */
  anchor: string;
};

export function WeekGrid({ anchor, ...rest }: WeekGridProps): ReactElement {
  return (
    <DayGrid
      {...rest}
      variant="week"
      days={daysOf(rangeOf('week', anchor))}
      pageTarget={(date, direction) => addLocalDays(date, 7 * direction)}
    />
  );
}
