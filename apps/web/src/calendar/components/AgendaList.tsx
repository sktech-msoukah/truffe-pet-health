// Agenda view [US-031] [FR-083] [NFR-022]: the items of the period grouped by day, in chronological order.
import { type CalendarItem as CalendarItemData } from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement } from 'react';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { CalendarItem } from './CalendarItem.tsx';
import { weekdayName } from './labels.ts';

export interface AgendaListProps {
  items: readonly CalendarItemData[];
  today: string;
  todayLabel: string;
  onOpen: (occurrenceId: string) => void;
}

function byDay(items: readonly CalendarItemData[]): [string, CalendarItemData[]][] {
  const map = new Map<string, CalendarItemData[]>();
  for (const item of items) {
    const list = map.get(item.dueDate);
    if (list) list.push(item);
    else map.set(item.dueDate, [item]);
  }
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
}

const timeOf = (item: CalendarItemData): string => item.dueTime ?? '';

export function AgendaList({ items, today, todayLabel, onOpen }: AgendaListProps): ReactElement {
  const format = useUserFormat();
  const days = byDay(items);
  return (
    <ol className="calendar-agenda">
      {days.map(([date, list]) => (
        <li key={date} className="calendar-agenda__day" data-date={date}>
          <h2 className="calendar-agenda__heading">
            {weekdayName(date, format.lang, 'long')} {format.formatDate(date)}
            {date === today ? (
              <span className="calendar-agenda__today"> ({todayLabel})</span>
            ) : null}
          </h2>
          <ul className="calendar-agenda__items">
            {[...list]
              .sort((a, b) => timeOf(a).localeCompare(timeOf(b)))
              .map((item) => (
                <li key={item.id}>
                  <CalendarItem item={item} onOpen={onOpen} />
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}
