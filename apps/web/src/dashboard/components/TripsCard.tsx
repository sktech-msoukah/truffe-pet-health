// Trips card [US-018] [FR-046] [NFR-022] (CL-23, 005 US-018 "Trips and pending imports", FR-046 half): at most 3 upcoming
// trips from `GET /v1/dashboard` (`trips`, `tripsTotal`, both absent when there is none or the read failed: treated as
// empty), each with its readiness status in words, and "Plan a trip". No extra request. The slot keeps a minimum height
// (CSS `.dashboard-trips`), so the trips arriving, or the overall words loading, never shift the page (CLS).
import { type DashboardTrip } from '@truffe-pet-health/shared/api/dashboard';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { OverallBadge } from '../../components/ui/index.ts';
import { regionName } from '../../travel/tripFormat.ts';
import { useTravelWords } from '../../travel/useTravelWords.ts';
import '../../styles/travel.css';

export interface TripsCardProps {
  trips?: readonly DashboardTrip[] | undefined;
  /** Total of upcoming trips (may exceed `trips`). */
  total?: number | undefined;
}

export function TripsCard({ trips, total }: TripsCardProps): ReactElement {
  const { t, i18n } = useTranslation('dashboard');
  const format = useUserFormat();
  const list = trips ?? [];
  const words = useTravelWords(list.length > 0);
  const count = Math.max(total ?? 0, list.length);
  return (
    <section
      className="dashboard-section dashboard-trips"
      data-section="trips"
      aria-labelledby="dashboard-trips-title"
    >
      <h2 id="dashboard-trips-title" className="dashboard-section__title">
        {t('tripsCard.title')}
      </h2>
      {list.length === 0 ? (
        <p className="dashboard-trips__empty">{t('tripsCard.empty')}</p>
      ) : (
        <ul className="dashboard-trips__list">
          {list.map((trip) => (
            <li key={trip.tripId} className="dashboard-trips__item">
              <p className="dashboard-trips__name">
                <Link
                  className="travel-target"
                  to={`/app/trips/${encodeURIComponent(trip.tripId)}`}
                >
                  {trip.name}
                </Link>
              </p>
              <p className="dashboard-trips__meta">
                {t('tripsCard.item', {
                  destination: regionName(trip.destination, i18n.language),
                  entryDate: format.formatDate(trip.entryDate),
                })}
              </p>
              <p className="dashboard-trips__status">
                {words.ready ? (
                  <OverallBadge status={trip.overall} label={words.overall(trip.overall)} />
                ) : (
                  <span className="dashboard-trips__badge-slot" aria-hidden="true">
                    &nbsp;
                  </span>
                )}
                {trip.stale ? (
                  <>
                    {' '}
                    <span className="dashboard-trips__stale">{t('tripsCard.stale')}</span>
                  </>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p className="dashboard-trips__actions">
        <Link to="/app/trips/new" className="ui-button ui-button--secondary">
          {t('tripsCard.plan')}
        </Link>
        {count > list.length ? (
          <>
            {' '}
            <Link className="travel-target" to="/app/trips">
              {t('tripsCard.seeAll', { count })}
            </Link>
          </>
        ) : null}
      </p>
    </section>
  );
}
