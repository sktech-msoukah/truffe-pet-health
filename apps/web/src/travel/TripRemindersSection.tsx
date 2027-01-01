// Trip reminders on the detail page [US-056] [FR-172] [NFR-022] (CL-20): the default reminder, the "trip moved" hint
// when it no longer matches the entry date, links to the 004 edit and the deadline-reminder dialog.
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { Alert, Button } from '../components/ui/index.ts';
import { CreateRemindersDialog } from './CreateRemindersDialog.tsx';
import type { TravelPlanView } from './api.ts';
import type { Translate } from './DeadlineText.tsx';
import '../styles/travel.css';

export interface TripRemindersSectionProps {
  /** The trip view (`GET /v1/travel-plans/{tripId}`). */
  plan: Pick<
    TravelPlanView,
    'tripId' | 'deadlineProposals' | 'reminders' | 'defaultReminder' | 'pets'
  >;
  /** Destination label for the proposal wording. */
  destination: string;
  /** Lead times of the default reminder, already formatted (for example "7 days, 1 day"). */
  leadsLabel: string;
}

export function TripRemindersSection({
  plan,
  destination,
  leadsLabel,
}: TripRemindersSectionProps): ReactElement {
  const { t: typedT } = useTranslation('travel');
  const t = typedT as unknown as Translate;
  const [open, setOpen] = useState(false);
  const format = useUserFormat();
  const def = plan.defaultReminder;
  const petNames = Object.fromEntries(plan.pets.map((p) => [p.petId, p.name]));
  // Deadline reminders whose date no longer matches the checklist (contract TripReminderRef.matchesChecklist).
  const outdated = plan.reminders.filter(
    (r) => r.kind === 'trip_deadline' && r.matchesChecklist === false,
  );
  const editable = def && !def.deleted;
  return (
    <section aria-labelledby="trip-reminders-title">
      <h2 id="trip-reminders-title">{t('reminders.section')}</h2>
      {editable ? (
        <>
          <p>{t('reminders.default', { leads: leadsLabel })}</p>
          {!def.matchesEntry ? <Alert tone="warning">{t('reminders.moved')}</Alert> : null}
          <Link className="travel-target" to={`/app/reminders/${def.seriesId}/edit`}>
            {t('reminders.edit')}
          </Link>
        </>
      ) : (
        <p>{t('reminders.none')}</p>
      )}
      {outdated.length > 0 ? (
        <div>
          <h3>{t('reminders.outdatedTitle')}</h3>
          <ul>
            {outdated.map((r) => {
              const pet = petNames[r.petId] ?? '';
              return (
                <li key={r.seriesId}>
                  {t('reminders.outdatedItem', { pet, date: format.formatDate(r.dueDate) })}{' '}
                  <Link className="travel-target" to={`/app/reminders/${r.seriesId}/edit`}>
                    {t('reminders.outdatedEdit', { pet })}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <div>
        <Button
          variant="secondary"
          onClick={() => {
            setOpen(true);
          }}
        >
          {t('reminders.open')}
        </Button>
      </div>
      <CreateRemindersDialog
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        tripId={plan.tripId}
        proposals={plan.deadlineProposals}
        petNames={petNames}
        destination={destination}
      />
    </section>
  );
}
