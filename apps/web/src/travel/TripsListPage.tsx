// Trips list [US-054] [FR-164] [FR-046] [NFR-022] (CL-19): upcoming and past tabs, cursor pages, empty, loading and
// error states. A status is always a word with an icon (OverallBadge), never colour alone.
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { Alert, Button, Skeleton } from '../components/ui/index.ts';
import { OverallBadge } from '../components/ui/OverallBadge.tsx';
import { useTravelPlans, type TravelScope } from './api.ts';
import type { Translate } from './DeadlineText.tsx';
import { datesText, regionName } from './tripFormat.ts';
import '../styles/travel.css';

function TripsPage({ scope, cursor }: { scope: TravelScope; cursor?: string }): ReactElement {
  const { t: typedT, i18n } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const lang = i18n.language.startsWith('fr') ? 'fr' : 'en';
  const user = useUserFormat();
  const query = useTravelPlans(scope, cursor);
  const [more, setMore] = useState(false);

  if (query.isPending)
    return <Skeleton size="list" label={t('loading')} className="trips-list__loading" />;
  if (query.isError)
    return (
      <Alert tone="danger" title={t('list.error')}>
        <Button
          variant="secondary"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('retry')}
        </Button>
      </Alert>
    );
  const { items, nextCursor } = query.data;
  if (items.length === 0 && cursor === undefined)
    return (
      <p className="trips-list__empty">
        {scope === 'upcoming' ? t('list.empty') : t('list.emptyPast')}
      </p>
    );
  return (
    <>
      <ul className="trips-list__items">
        {items.map((trip) => (
          <li key={trip.tripId} className="trips-list__item">
            <Link to={`/app/trips/${trip.tripId}`} className="travel-target trips-list__link">
              {trip.name}
            </Link>
            <p className="trips-list__meta">
              {regionName(trip.destination, lang)} · {datesText(trip, t, user.formatDate)}
            </p>
            <p className="trips-list__status">
              <OverallBadge
                status={trip.latest.overall}
                label={t(`overall.${trip.latest.overall}`)}
              />
              {scope === 'past' ? <span> {t('list.pastLabel')}</span> : null}
            </p>
          </li>
        ))}
      </ul>
      {nextCursor ? (
        more ? (
          <TripsPage scope={scope} cursor={nextCursor} />
        ) : (
          <Button
            variant="secondary"
            onClick={() => {
              setMore(true);
            }}
          >
            {t('list.loadMore')}
          </Button>
        )
      ) : null}
    </>
  );
}

export function TripsListPage(): ReactElement {
  const { t: typedT } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const [scope, setScope] = useState<TravelScope>('upcoming');
  const location = useLocation();
  const deleted = (location.state as { deleted?: boolean } | null)?.deleted === true;
  const tabs: TravelScope[] = ['upcoming', 'past'];
  return (
    <section aria-labelledby="trips-title" className="trips-list">
      <h1 id="trips-title">{t('list.title')}</h1>
      {deleted ? <Alert tone="success">{t('detail.deleted')}</Alert> : null}
      <p className="trips-list__actions">
        <Link className="travel-target" to="/app/trips/new">
          {t('list.plan')}
        </Link>{' '}
        ·{' '}
        <Link className="travel-target" to="/app/trips/check">
          {t('list.quickCheck')}
        </Link>
      </p>
      <div role="group" aria-label={t('list.title')} className="trips-list__tabs">
        {tabs.map((tab) => (
          <Button
            key={tab}
            variant={tab === scope ? 'primary' : 'secondary'}
            aria-pressed={tab === scope}
            onClick={() => {
              setScope(tab);
            }}
          >
            {t(`list.${tab}`)}
          </Button>
        ))}
      </div>
      <div aria-live="polite">
        <TripsPage key={scope} scope={scope} />
      </div>
    </section>
  );
}
