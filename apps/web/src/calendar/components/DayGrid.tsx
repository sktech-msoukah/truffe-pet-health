// Shared day grid of the month and week views [US-031] [FR-084] [NFR-022] [NFR-002]: `grid` > `row` > `gridcell`
// (DayCell), one roving tabindex stop, arrow keys, Home, End, PageUp and PageDown. Rows are fixed, so the grid
// never changes size when data arrives.
import { type CalendarItem as CalendarItemData } from '@truffe-pet-health/shared/api/reminders';
import { useEffect, useRef, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { DayCell } from '../../components/ui/index.ts';
import { addLocalDays, weekdayIndex } from '../dates.ts';
import { type UseDragRescheduleResult } from '../useDragReschedule.ts';
import { CalendarItem } from './CalendarItem.tsx';
import { weekdayName } from './labels.ts';

export interface DayGridProps {
  variant: 'month' | 'week';
  /** All the days of the grid, a multiple of 7, Monday first. */
  days: readonly string[];
  items: readonly CalendarItemData[];
  today: string;
  /** Days of this month are shown normally, the others are dimmed (month view). */
  monthOf?: string;
  /** Day with the roving tab stop. */
  focusDate: string;
  selectedDate?: string | undefined;
  /** Accessible name of the grid (the period shown). */
  label: string;
  /** Items shown per cell before "+N more". */
  maxItems?: number;
  busy?: boolean;
  onFocusDate: (date: string) => void;
  /** Target of PageUp (-1) and PageDown (1). */
  pageTarget: (date: string, direction: 1 | -1) => string;
  onSelectDay: (date: string) => void;
  onOpen: (occurrenceId: string) => void;
  onMore: (date: string) => void;
  drag?: UseDragRescheduleResult;
}

export function DayGrid({
  variant,
  days,
  items,
  today,
  monthOf,
  focusDate,
  selectedDate,
  label,
  maxItems = Number.POSITIVE_INFINITY,
  busy = false,
  onFocusDate,
  pageTarget,
  onSelectDay,
  onOpen,
  onMore,
  drag,
}: DayGridProps): ReactElement {
  const { t } = useTranslation('calendar');
  const format = useUserFormat();
  const gridRef = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);

  // Move DOM focus after a keyboard move once the cell exists (the grid may have changed period).
  useEffect(() => {
    if (!moveFocus.current) return;
    const cell = gridRef.current?.querySelector<HTMLElement>(
      `[role="gridcell"][data-date="${focusDate}"]`,
    );
    if (cell) {
      moveFocus.current = false;
      cell.focus();
    }
  }, [focusDate, days]);

  const byDate = new Map<string, CalendarItemData[]>();
  for (const item of items) {
    const list = byDate.get(item.dueDate);
    if (list) list.push(item);
    else byDate.set(item.dueDate, [item]);
  }
  const stop = days.includes(focusDate) ? focusDate : (days[0] ?? focusDate);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    if (target.getAttribute('role') !== 'gridcell') return;
    const date = target.dataset.date;
    if (!date) return;
    let next: string | null = null;
    switch (event.key) {
      case 'ArrowLeft':
        next = addLocalDays(date, -1);
        break;
      case 'ArrowRight':
        next = addLocalDays(date, 1);
        break;
      case 'ArrowUp':
        next = addLocalDays(date, -7);
        break;
      case 'ArrowDown':
        next = addLocalDays(date, 7);
        break;
      case 'Home':
        next = addLocalDays(date, -weekdayIndex(date));
        break;
      case 'End':
        next = addLocalDays(date, 6 - weekdayIndex(date));
        break;
      case 'PageUp':
        next = pageTarget(date, -1);
        break;
      case 'PageDown':
        next = pageTarget(date, 1);
        break;
      default:
        return;
    }
    event.preventDefault();
    moveFocus.current = true;
    onFocusDate(next);
  };

  const weeks: string[][] = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));

  return (
    // Keys bubble from the focusable gridcells; the grid itself is not a tab stop.
    // eslint-disable-next-line jsx-a11y/interactive-supports-focus
    <div
      ref={gridRef}
      role="grid"
      aria-label={label}
      aria-busy={busy || undefined}
      className={`calendar-grid calendar-grid--${variant}`}
      onKeyDown={onKeyDown}
    >
      <div role="row" className="calendar-grid__row calendar-grid__row--head">
        {(weeks[0] ?? []).map((date) => (
          <div
            key={date}
            role="columnheader"
            className="calendar-grid__head"
            aria-label={weekdayName(date, format.lang, 'long')}
          >
            {weekdayName(date, format.lang, 'short')}
          </div>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0]} role="row" className="calendar-grid__row">
          {week.map((date) => {
            const list = byDate.get(date) ?? [];
            const shown = list.slice(0, maxItems);
            const hidden = list.length - shown.length;
            return (
              <DayCell
                key={date}
                date={date}
                dayNumber={Number(date.slice(8))}
                label={t('item.dayLabel', {
                  date: `${weekdayName(date, format.lang, 'long')} ${format.formatDate(date)}`,
                  count: list.length,
                })}
                today={date === today}
                todayLabel={t('nav.today')}
                selected={date === selectedDate}
                outsideMonth={monthOf !== undefined && date.slice(0, 7) !== monthOf.slice(0, 7)}
                dropTarget={drag?.isDropTarget(date) ?? false}
                tabIndex={date === stop ? 0 : -1}
                onSelect={onSelectDay}
              >
                {list.length > 0 ? (
                  <>
                    {shown.map((item) => (
                      <CalendarItem
                        key={item.id}
                        item={item}
                        compact={variant === 'month'}
                        {...(drag ? { drag } : {})}
                        onOpen={onOpen}
                      />
                    ))}
                    {hidden > 0 ? (
                      <button
                        type="button"
                        className="calendar-grid__more"
                        onClick={() => {
                          onMore(date);
                        }}
                      >
                        {t('item.more', { count: hidden })}
                      </button>
                    ) : null}
                    {variant === 'month' ? (
                      <button
                        type="button"
                        className="calendar-grid__badge"
                        aria-label={t('item.dayLabel', {
                          date: format.formatDate(date),
                          count: list.length,
                        })}
                        onClick={() => {
                          onMore(date);
                        }}
                      >
                        {list.length}
                      </button>
                    ) : null}
                  </>
                ) : null}
              </DayCell>
            );
          })}
        </div>
      ))}
    </div>
  );
}
