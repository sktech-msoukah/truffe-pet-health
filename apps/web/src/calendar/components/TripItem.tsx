// Trip layer item of the calendar [US-031] [FR-172] [NFR-022] (CL-22, 004 US-032): a saved trip from its entry date to its
// return date, with its readiness status in words (never colour alone) and a link to its checklist.
import { type CalendarTrip } from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { OverallBadge } from '../../components/ui/index.ts';
import { regionName } from '../../travel/tripFormat.ts';
import { type TravelWords } from '../../travel/useTravelWords.ts';
import '../../styles/travel.css';

export interface TripItemProps {
  trip: CalendarTrip;
  words: TravelWords;
}

export function TripItem({ trip, words }: TripItemProps): ReactElement {
  const { t, i18n } = useTranslation('calendar');
  const format = useUserFormat();
  const entry = format.formatDate(trip.entryDate);
  return (
    <li className="calendar-trip" data-trip-id={trip.tripId} data-overall={trip.overall}>
      <p className="calendar-trip__title">
        <span className="calendar-trip__kind">{t('trip.kind')}</span> {trip.name}
      </p>
      <p className="calendar-trip__span">
        {trip.returnDate
          ? t('trip.span', { entryDate: entry, returnDate: format.formatDate(trip.returnDate) })
          : entry}
        {' · '}
        {regionName(trip.destination, i18n.language)}
      </p>
      <p className="calendar-trip__status">
        {words.ready ? (
          <OverallBadge status={trip.overall} label={words.overall(trip.overall)} />
        ) : (
          <span aria-hidden="true">&nbsp;</span>
        )}{' '}
        <Link className="travel-target" to={`/app/trips/${encodeURIComponent(trip.tripId)}`}>
          {t('trip.openChecklist')}
        </Link>
      </p>
    </li>
  );
}
