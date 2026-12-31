// One calendar item [US-031] [FR-084] [NFR-022]: pet colour (with shape), pet name, category icon and label,
// title and state in text. A button: it opens the detail panel (`?occurrence=<id>`).
import { type CalendarItem as CalendarItemData } from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { CategoryIcon, PetColourDot } from '../../components/ui/index.ts';
import { MANAGED_KINDS, type UseDragRescheduleResult } from '../useDragReschedule.ts';

export interface CalendarItemProps {
  item: CalendarItemData;
  /** Month cells use the compact variant (the full text stays in the accessible name). */
  compact?: boolean;
  onOpen: (occurrenceId: string) => void;
  /** Pointer drag to another day (month and week grids only). */
  drag?: UseDragRescheduleResult;
}

/** The id the detail panel and the actions use: the occurrence id, or the item id for a projected one. */
export function itemKey(item: CalendarItemData): string {
  return item.occurrenceId ?? item.id;
}

export function CalendarItem({
  item,
  compact = false,
  onOpen,
  drag,
}: CalendarItemProps): ReactElement {
  const { t } = useTranslation(['calendar', 'reminders']);
  const format = useUserFormat();
  const category = t(`calendar:category.${item.category}`);
  const state = t(`reminders:state.${item.state}`);
  const time = item.dueTime ? t('calendar:item.atTime', { time: item.dueTime }) : '';
  const closed = item.state === 'done' || item.state === 'skipped' || item.state === 'cancelled';
  const managed = MANAGED_KINDS.includes(item.kind);
  // Trip reminders (010 CL-22) keep their drag and drop (the user may move them) but are labelled like managed items.
  const tripKind = item.kind === 'trip' || item.kind === 'trip_deadline';
  const labelled = managed || tripKind;
  const kindLabel =
    item.kind === 'dose' || item.kind === 'appointment'
      ? t(`calendar:kind.${item.kind}`)
      : item.kind === 'trip'
        ? t('calendar:trip.kind')
        : item.kind === 'trip_deadline'
          ? t('calendar:trip.deadlineReminder')
          : '';
  const dose = item.kind === 'dose' && item.dosageText ? item.dosageText : '';
  const petText = `${item.petName}${time ? ` · ${time}` : ''}`;
  const dateText = t('calendar:item.onDate', { date: format.formatDate(item.dueDate) });
  // Label in Name (WCAG 2.5.3): managed items start with the visible strings in their visible order
  // (title, pet, kind, dosage, category, state), the date comes last. Plain reminders keep their 004 name.
  const label = labelled
    ? [item.title, petText, kindLabel, dose, category, state, dateText].filter(Boolean).join(', ')
    : t('calendar:item.label', {
        title: item.title,
        petName: petText,
        category,
        state,
        date: format.formatDate(item.dueDate),
      });
  const dragProps = (managed ? undefined : drag)?.getItemProps({
    occurrenceId: itemKey(item),
    kind: item.kind,
    title: item.title,
    dueDate: item.dueDate,
    dueTime: item.dueTime,
    state: item.state,
    version: item.version,
  });
  const classes = [
    'calendar-item',
    compact ? 'calendar-item--compact' : '',
    closed ? 'is-closed' : '',
    labelled ? `calendar-item--${item.kind}` : '',
    `is-${item.state.replace('_', '-')}`,
    dragProps?.className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      {...dragProps}
      type="button"
      className={classes}
      aria-label={label}
      data-occurrence-id={itemKey(item)}
      data-state={item.state}
      data-kind={item.kind}
      onClick={() => {
        onOpen(itemKey(item));
      }}
    >
      <PetColourDot index={item.petColour} />
      <span className="calendar-item__text">
        <span className="calendar-item__title">{item.title}</span>{' '}
        <span className="calendar-item__meta">
          {item.petName}
          {time ? ` · ${time}` : ''}
        </span>{' '}
        {labelled ? <span className="calendar-item__kind">{kindLabel}</span> : null}{' '}
        {dose ? <span className="calendar-item__dosage">{dose}</span> : null}{' '}
        <CategoryIcon
          category={item.category}
          label={category}
          className="calendar-item__category"
        />
        {item.state !== 'scheduled' ? (
          <>
            {' '}
            <span className="calendar-item__state">{state}</span>
          </>
        ) : null}
      </span>
    </button>
  );
}
