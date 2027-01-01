// Calendar page [US-031] [FR-083] [FR-084] [FR-085] [FR-089] [NFR-002] [NFR-022] [NFR-024]: month, week and agenda
// views, toolbar, saved filter, empty state. State lives in the URL: `?view=month|week|agenda&date=YYYY-MM-DD`
// and `&occurrence=<id>` for the detail panel (T024). Quick add (T025) opens from a day or the Add button.
import { type CalendarFilterInput } from '@truffe-pet-health/shared/api/reminders';
import { Suspense, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { useCalendar, useCalendarFilter, usePutCalendarFilter } from '../api/reminders.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, SegmentedControl } from '../components/ui/index.ts';
import { useTravelWords } from '../travel/useTravelWords.ts';
import { AgendaList } from './components/AgendaList.tsx';
import { TripItem } from './components/TripItem.tsx';
import { FilterBar } from './components/FilterBar.tsx';
import { monthTitle } from './components/labels.ts';
import { MonthGrid } from './components/MonthGrid.tsx';
import { WeekGrid } from './components/WeekGrid.tsx';
import {
  CALENDAR_VIEWS,
  daysOf,
  deviceToday,
  isLocalDate,
  mondayOf,
  rangeOf,
  shiftAnchor,
  type CalendarView,
} from './dates.ts';
import { DetailPanel, QuickAddDialog } from './panels.tsx';
import { useDragReschedule, type DragOutcome } from './useDragReschedule.ts';

const WIDE_QUERY = '(min-width: 48rem)';
const NO_FILTER: CalendarFilterInput = { petIds: [], categories: [] };

function defaultView(): CalendarView {
  const wide = typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches;
  return wide ? 'month' : 'agenda';
}

export function CalendarPage(): ReactElement {
  const { t } = useTranslation(['calendar', 'reminders']);
  const format = useUserFormat();
  const [params, setParams] = useSearchParams();
  const [fallbackView] = useState(defaultView);
  const [quickAdd, setQuickAdd] = useState<{ date?: string } | null>(null);
  const location = useLocation();
  const [announcement, setAnnouncement] = useState(() => {
    const flag = (location.state as { reminderForm?: string } | null)?.reminderForm;
    if (flag === 'created') return t('reminders:form.created');
    if (flag === 'saved') return t('reminders:form.updated');
    return '';
  });

  const viewParam = params.get('view');
  const view: CalendarView = CALENDAR_VIEWS.find((v) => v === viewParam) ?? fallbackView;
  const dateParam = params.get('date');
  const hasDate = isLocalDate(dateParam);
  const [anchor, setAnchor] = useState(() => (hasDate ? dateParam : deviceToday()));
  const urlAnchor = hasDate ? dateParam : undefined;
  // The URL is the source of truth: follow it when it carries a date.
  const shownAnchor = urlAnchor ?? anchor;
  const occurrence = params.get('occurrence');

  const [focusDate, setFocusDate] = useState(shownAnchor);

  const setUrl = (patch: Record<string, string | null>, replace = false): void => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace },
    );
  };

  // Saved filter: "empty" means all; a local copy keeps it applied if the save fails (CL-14).
  const savedFilter = useCalendarFilter();
  const putFilter = usePutCalendarFilter();
  const [localFilter, setLocalFilter] = useState<CalendarFilterInput | null>(null);
  const filter: CalendarFilterInput =
    localFilter ??
    (savedFilter.data
      ? { petIds: savedFilter.data.petIds, categories: savedFilter.data.categories }
      : NO_FILTER);
  const changeFilter = (next: CalendarFilterInput): void => {
    setLocalFilter(next);
    putFilter.mutate(next, {
      onSuccess: () => {
        setLocalFilter(null);
      },
    });
  };

  const drag = useDragReschedule({
    onOutcome: (outcome: DragOutcome) => {
      if (outcome.kind === 'moved') {
        setAnnouncement(
          t('calendar:drag.moved', {
            title: outcome.item.title,
            date: format.formatDate(outcome.date),
          }),
        );
      } else {
        setAnnouncement(
          outcome.kind === 'read_only' ? t('calendar:drag.readOnly') : t('calendar:drag.failed'),
        );
      }
    },
  });

  const range = rangeOf(view, shownAnchor);
  const calendar = useCalendar({
    ...range,
    ...(filter.petIds.length > 0 ? { petIds: filter.petIds } : {}),
    ...(filter.categories.length > 0 ? { categories: filter.categories } : {}),
  });
  const data = calendar.data;
  const today = data?.today ?? deviceToday();
  const items = data?.items ?? [];
  // 010 trip layer (FR-172, CL-22): `trips` may be absent (none, or the read failed): treated as empty.
  const trips = data?.trips ?? [];
  const words = useTravelWords(trips.length > 0);

  const periodTitle =
    view === 'month'
      ? monthTitle(shownAnchor, format.lang)
      : `${format.formatDate(range.from)} – ${format.formatDate(range.to)}`;

  const goTo = (date: string, nextView: CalendarView = view): void => {
    setAnchor(date);
    setFocusDate(date);
    setUrl({ view: nextView, date });
  };

  const onFocusDate = (date: string): void => {
    setFocusDate(date);
    const days = daysOf(range);
    // Month view also shows days of the adjacent months: leaving the shown month (PageDown on the 1st,
    // or an arrow into a trailing day) shows the new month (FR-084).
    const leavesMonth = view === 'month' && date.slice(0, 7) !== shownAnchor.slice(0, 7);
    if (!days.includes(date) || leavesMonth) {
      setAnchor(date);
      setUrl({ view, date }, true);
    }
  };

  const openItem = (occurrenceId: string): void => {
    lastOpened.current = occurrenceId;
    setUrl({ occurrence: occurrenceId });
  };

  // Focus returns to the item that opened the panel (NFR-022).
  const lastOpened = useRef<string | null>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !occurrence && lastOpened.current) {
      const id = lastOpened.current;
      document.querySelector<HTMLElement>(`[data-occurrence-id="${CSS.escape(id)}"]`)?.focus();
      lastOpened.current = null;
    }
    wasOpen.current = occurrence !== null;
  }, [occurrence]);

  const onJump = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get('jump');
    if (typeof value === 'string' && isLocalDate(value)) goTo(value);
  };

  const gridProps = {
    items,
    today,
    focusDate,
    selectedDate: urlAnchor,
    label: periodTitle,
    busy: calendar.isFetching,
    onFocusDate,
    onSelectDay: (date: string) => {
      setQuickAdd({ date });
    },
    onOpen: openItem,
    drag,
    onMore: (date: string) => {
      goTo(date, 'agenda');
    },
  };

  const onlyPet = filter.petIds.length === 1 ? filter.petIds[0] : undefined;
  const activeFilter = filter.petIds.length > 0 || filter.categories.length > 0;
  const empty = data !== undefined && items.length === 0 && trips.length === 0;

  return (
    <section className="page calendar">
      <PageHeading>{t('calendar:title')}</PageHeading>

      <div className="calendar-toolbar" role="group" aria-label={t('calendar:nav.label')}>
        <div className="calendar-toolbar__nav">
          <Button
            variant="secondary"
            onClick={() => {
              goTo(today);
            }}
          >
            {t('calendar:nav.today')}
          </Button>
          <Button
            variant="secondary"
            aria-label={t('calendar:nav.previous')}
            onClick={() => {
              goTo(shiftAnchor(view, shownAnchor, -1));
            }}
          >
            <span aria-hidden="true">‹</span>
          </Button>
          <Button
            variant="secondary"
            aria-label={t('calendar:nav.next')}
            onClick={() => {
              goTo(shiftAnchor(view, shownAnchor, 1));
            }}
          >
            <span aria-hidden="true">›</span>
          </Button>
        </div>
        <p className="calendar-toolbar__period" aria-live="polite">
          {periodTitle}
        </p>
        <SegmentedControl
          legend={t('calendar:views.label')}
          name="calendar-view"
          value={view}
          options={CALENDAR_VIEWS.map((v) => ({ value: v, label: t(`calendar:views.${v}`) }))}
          onChange={(next) => {
            setUrl({ view: next }, true);
          }}
        />
        <form className="calendar-toolbar__jump" onSubmit={onJump}>
          <label htmlFor="calendar-jump">{t('calendar:nav.jumpLabel')}</label>
          <input
            id="calendar-jump"
            name="jump"
            type="date"
            className="ui-input"
            defaultValue={shownAnchor}
          />
          <Button type="submit" variant="secondary">
            {t('calendar:nav.jumpApply')}
          </Button>
        </form>
        <Button
          onClick={() => {
            setQuickAdd({});
          }}
        >
          {t('calendar:nav.add')}
        </Button>
      </div>

      <FilterBar
        pets={data?.pets ?? []}
        petsLoaded={data !== undefined}
        filter={filter}
        onChange={changeFilter}
        saveFailed={putFilter.isError}
      />

      <div className="calendar-status">
        {calendar.isPending ? <p role="status">{t('calendar:loading')}</p> : null}
        {calendar.isError ? (
          <Alert tone="danger">
            <p>{t('calendar:error')}</p>
            <Button
              variant="secondary"
              onClick={() => {
                void calendar.refetch();
              }}
            >
              {t('calendar:retry')}
            </Button>
          </Alert>
        ) : null}
        {data?.truncated ? <Alert tone="warning">{t('calendar:truncated')}</Alert> : null}
        {empty && !calendar.isError ? (
          <div className="calendar-empty">
            <h2>{t('calendar:empty.title')}</h2>
            <p>{activeFilter ? t('calendar:empty.filtered') : t('calendar:empty.body')}</p>
            <Button
              onClick={() => {
                setQuickAdd({});
              }}
            >
              {t('calendar:empty.action')}
            </Button>
          </div>
        ) : null}
      </div>

      {trips.length > 0 ? (
        <section className="calendar-trips" aria-labelledby="calendar-trips-title">
          <h2 id="calendar-trips-title" className="calendar-trips__title">
            {t('calendar:trip.kind')}
          </h2>
          <ul className="calendar-trips__list">
            {trips.map((trip) => (
              <TripItem key={trip.tripId} trip={trip} words={words} />
            ))}
          </ul>
        </section>
      ) : null}

      <div className="calendar-view" aria-busy={calendar.isFetching || undefined}>
        {view === 'month' ? <MonthGrid {...gridProps} anchor={shownAnchor} /> : null}
        {view === 'week' ? <WeekGrid {...gridProps} anchor={mondayOf(shownAnchor)} /> : null}
        {view === 'agenda' && items.length > 0 ? (
          <AgendaList
            items={items}
            today={today}
            todayLabel={t('calendar:nav.today')}
            onOpen={openItem}
          />
        ) : null}
      </div>

      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>

      <Suspense fallback={null}>
        {occurrence ? (
          <DetailPanel
            occurrenceId={occurrence}
            onClose={() => {
              setUrl({ occurrence: null });
            }}
          />
        ) : null}
        {quickAdd ? (
          <QuickAddDialog
            {...(quickAdd.date ? { date: quickAdd.date } : {})}
            {...(onlyPet ? { petId: onlyPet } : {})}
            onCreated={() => {
              setAnnouncement(t('calendar:quickAdd.success'));
            }}
            onClose={() => {
              setQuickAdd(null);
            }}
          />
        ) : null}
      </Suspense>
    </section>
  );
}
