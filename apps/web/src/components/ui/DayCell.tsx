import { useId, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';

export interface DayCellProps {
  /** ISO date `YYYY-MM-DD`, exposed as `data-date` for drag-and-drop hit testing. */
  date: string;
  /** Visible day number. */
  dayNumber: number;
  /** Full translated date (+ count), the cell's accessible description (WCAG 2.5.3: the name stays the visible text). */
  label: string;
  selected?: boolean;
  today?: boolean;
  /** Translated "Today"; rendered for assistive technology when `today`. */
  todayLabel?: string;
  /** Day of a neighbouring month. */
  outsideMonth?: boolean;
  /** Pointer is dragging an item over this cell: adds the `is-drop-target` class. */
  dropTarget?: boolean;
  /** Roving tabindex: the grid gives 0 to one cell and -1 to the others. */
  tabIndex?: 0 | -1;
  /** Click, Enter or Space. */
  onSelect?: (date: string) => void;
  /** Calendar items for the day. */
  children?: ReactNode;
  className?: string;
}

/**
 * DayCell [T008] [FR-084] [NFR-022]: `gridcell` of the month grid. Must sit inside `role="row"`
 * inside `role="grid"`. Selection uses `aria-selected` plus a border and check mark (not colour only).
 */
export function DayCell({
  date,
  dayNumber,
  label,
  selected = false,
  today = false,
  todayLabel,
  outsideMonth = false,
  dropTarget = false,
  tabIndex = -1,
  onSelect,
  children,
  className,
}: DayCellProps): ReactElement {
  const descriptionId = useId();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) return; // keys belong to items inside the cell
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect?.(date);
    }
  };
  const classes = [
    'ui-day-cell',
    today ? 'is-today' : '',
    outsideMonth ? 'is-outside' : '',
    dropTarget ? 'is-drop-target' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div
      role="gridcell"
      aria-selected={selected}
      aria-describedby={descriptionId}
      aria-current={today ? 'date' : undefined}
      tabIndex={tabIndex}
      data-date={date}
      className={classes}
      onClick={(event) => {
        if (
          event.target === event.currentTarget ||
          !(event.target as HTMLElement).closest('button, a')
        ) {
          onSelect?.(date);
        }
      }}
      onKeyDown={onKeyDown}
    >
      <span className="ui-day-cell__number">{dayNumber}</span>
      <span id={descriptionId} className="visually-hidden" aria-hidden="true">
        {label}
      </span>
      {children ? <div className="ui-day-cell__items">{children}</div> : null}
      {today && todayLabel ? <span className="visually-hidden">{todayLabel}</span> : null}
    </div>
  );
}
