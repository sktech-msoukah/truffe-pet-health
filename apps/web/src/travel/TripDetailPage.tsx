// Trip detail [US-054] [FR-164] [FR-172] [NFR-022] [NFR-034] (CL-15, CL-19): re-evaluated on open (staleTime 0),
// edit through the wizard, delete with confirmation, 409 conflict dialog, past trips read-only, archived pet label,
// results history and trip reminders.
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { ApiClientError } from '../api/client.ts';
import { Alert, Button, Dialog, Skeleton } from '../components/ui/index.ts';
import { travelConflictReason, useDeleteTravelPlan, useTravelPlan } from './api.ts';
import type { Translate } from './DeadlineText.tsx';
import { datesText, leadsText, regionName } from './tripFormat.ts';
import { TripChecklist } from './TripChecklist.tsx';
import { TripHistory } from './TripHistory.tsx';
import { TripRemindersSection } from './TripRemindersSection.tsx';
import '../styles/travel.css';

const DEFAULT_LEADS = [30, 7];

/** Default leads (CL-20) whose send date (entry date minus the lead) is today or later. */
function futureLeads(entryDate: string): number[] {
  const entry = Date.parse(`${entryDate}T00:00:00Z`);
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return DEFAULT_LEADS.filter((lead) => entry - lead * 86_400_000 >= today);
}

export function TripDetailPage(): ReactElement {
  const { t: typedT, i18n } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const lang = i18n.language.startsWith('fr') ? 'fr' : 'en';
  const { tripId } = useParams();
  const navigate = useNavigate();
  const user = useUserFormat();
  const query = useTravelPlan(tripId, lang);
  const remove = useDeleteTravelPlan();
  const [confirming, setConfirming] = useState(false);
  const [conflict, setConflict] = useState(false);

  const back = (
    <Link className="travel-target" to="/app/trips">
      {t('detail.back')}
    </Link>
  );
  if (query.isPending)
    return (
      <section>
        <Skeleton size="card" label={t('loading')} />
      </section>
    );
  if (query.isError || !query.data) {
    const missing = query.error instanceof ApiClientError && query.error.status === 404;
    return (
      <section>
        <p>{back}</p>
        <Alert tone="danger" title={missing ? t('detail.notFound') : t('errors.load')}>
          {missing ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('retry')}
            </Button>
          )}
        </Alert>
      </section>
    );
  }

  const plan = query.data;
  const past = plan.past === true;
  const destination = regionName(plan.destination, lang);
  const petNames = Object.fromEntries(
    plan.pets.map((p) => [
      p.petId,
      p.status === 'archived' ? `${p.name} (${t('list.archived')})` : p.name,
    ]),
  );
  const hasArchived = plan.pets.some((p) => p.status === 'archived');
  const deleteReason = remove.error ? travelConflictReason(remove.error) : undefined;

  const doDelete = (): void => {
    remove.mutate(
      { tripId: plan.tripId, version: plan.version },
      {
        onSuccess: () => {
          setConfirming(false);
          void navigate('/app/trips', { state: { deleted: true } });
        },
        onError: (error) => {
          setConfirming(false);
          if (error instanceof ApiClientError && error.status === 409) setConflict(true);
        },
      },
    );
  };

  return (
    <section aria-labelledby="trip-title" className="trip-detail">
      <p>{back}</p>
      <h1 id="trip-title">{t('detail.title', { destination })}</h1>
      <p className="trip-detail__meta">
        {plan.name} · {datesText(plan, t, user.formatDate)}
      </p>
      {past ? <Alert tone="info">{t('detail.pastReadOnly')}</Alert> : null}
      {hasArchived ? <Alert tone="warning">{t('detail.archivedPets')}</Alert> : null}
      {remove.isError && !conflict ? <Alert tone="danger">{t('errors.save')}</Alert> : null}
      {!past ? (
        <div className="trip-detail__actions">
          <Link className="travel-target" to="/app/trips/new" state={{ editTrip: plan }}>
            {t('detail.edit')}
          </Link>
          <Button
            variant="secondary"
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t('detail.delete')}
          </Button>
        </div>
      ) : null}

      <TripChecklist result={plan.result} petNames={petNames} />

      {!past ? (
        <TripRemindersSection
          plan={plan}
          destination={destination}
          leadsLabel={leadsText(futureLeads(plan.entryDate), lang)}
        />
      ) : null}
      <TripHistory tripId={plan.tripId} />

      <Dialog
        open={confirming}
        onClose={() => {
          setConfirming(false);
        }}
        busy={remove.isPending}
        title={t('detail.delete')}
        description={t('detail.deleteConfirm')}
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setConfirming(false);
              }}
            >
              {t('detail.cancel')}
            </Button>
            <Button variant="danger" onClick={doDelete} disabled={remove.isPending}>
              {t('detail.deleteYes')}
            </Button>
          </>
        }
      />
      <Dialog
        open={conflict}
        onClose={() => {
          setConflict(false);
          remove.reset();
        }}
        title={t('errors.conflict')}
        description={deleteReason === 'trip_past' ? t('errors.trip_past') : undefined}
        actions={
          <Button
            onClick={() => {
              setConflict(false);
              remove.reset();
            }}
          >
            {t('retry')}
          </Button>
        }
      />
    </section>
  );
}
