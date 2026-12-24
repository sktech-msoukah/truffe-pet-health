// Month view [US-031] [FR-083] [FR-084]: 6 fixed weeks, Monday first, so the grid never changes height.
import { type ReactElement } from 'react';
import { addMonths, daysOf, rangeOf } from '../dates.ts';
import { DayGrid, type DayGridProps } from './DayGrid.tsx';

export type MonthGridProps = Omit<DayGridProps, 'variant' | 'days' | 'pageTarget' | 'monthOf'> & {
  /** Any date of the month shown. */
  anchor: string;
};

export const MONTH_MAX_ITEMS = 3;

export function MonthGrid({ anchor, ...rest }: MonthGridProps): ReactElement {
  return (
    <DayGrid
      {...rest}
      variant="month"
      days={daysOf(rangeOf('month', anchor))}
      monthOf={anchor}
      maxItems={rest.maxItems ?? MONTH_MAX_ITEMS}
      pageTarget={(date, direction) => addMonths(date, direction)}
    />
  );
}
