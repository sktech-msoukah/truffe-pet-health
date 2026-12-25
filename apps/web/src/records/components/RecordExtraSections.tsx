// Course and appointment sections of the record detail page [US-027] [US-028] [FR-071] [FR-074] [FR-077] (T023):
// a medication course shows its status, "Stop the course" and its doses; a planned visit asks "Did this appointment
// take place?" (Yes opens the prefilled visit form, No cancels it) and offers "Change the date or time".
// `RecordDetailPage` renders this component below the linked reminders. Nothing here interprets a value (FR-079).
import { type PetDetail } from '@truffe-pet-health/shared/api/pets';
import { type RecordView } from '@truffe-pet-health/shared/api/records';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { recordErrorState, useCancelAppointment } from '../../api/records.ts';
import { Alert, Button, Dialog, StatusBadge, UserText } from '../../components/ui/index.ts';
import { useNetworkStatus } from '../../pwa/network-status.ts';
import { CompleteAppointmentDialog } from './CompleteAppointmentDialog.tsx';
import { DoseList } from './DoseList.tsx';
import { StopCourseDialog } from './StopCourseDialog.tsx';
import { useToday } from './useToday.ts';
import '../../styles/records.css';

export interface RecordExtraSectionsProps {
  petId: string;
  record: RecordView;
  /** The pet (name, species, `derived.readOnly`). */
  pet: PetDetail;
  /** The pet is archived: every write action must be hidden or disabled. */
  readOnly: boolean;
}

function CourseSection({
  petId,
  record,
  readOnly,
}: Pick<RecordExtraSectionsProps, 'petId' | 'record' | 'readOnly'>): ReactElement {
  const { t } = useTranslation('records');
  const format = useUserFormat();
  const { online } = useNetworkStatus();
  const [stopOpen, setStopOpen] = useState(false);
  const [message, setMessage] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const course = record.course;
  const state = course?.state;
  const badge = state === 'stopped' ? 'skipped' : state === 'ended' ? 'ended' : 'active';

  return (
    <>
      <section aria-labelledby="record-course" className="records-section records-course">
        <h2 id="record-course" ref={heading} tabIndex={-1}>
          {t('course.titleOne')}
        </h2>
        {state ? (
          <div className="records-course__status">
            <StatusBadge status={badge} label={t(`status.course.${state}`)} />
            {state === 'stopped' && course?.stoppedOn ? (
              <span>{t('course.stoppedOn', { date: format.formatDate(course.stoppedOn) })}</span>
            ) : null}
            {state === 'active' && course?.nextDose ? (
              <span>
                {t('course.nextDose', {
                  date: format.formatDate(course.nextDose.dueDate),
                  time: course.nextDose.dueTime,
                })}
              </span>
            ) : null}
          </div>
        ) : null}
        {state === 'stopped' && course?.stopReason ? (
          <p>
            {t('course.reasonLabel')}: <UserText>{course.stopReason}</UserText>
          </p>
        ) : null}
        <div role="status" className="records-course__live">
          {message ? <Alert tone="success">{message}</Alert> : null}
        </div>
        {state === 'active' && !readOnly ? (
          <div className="page-actions">
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => {
                setStopOpen(true);
              }}
            >
              {t('course.stop')}
            </Button>
          </div>
        ) : null}
      </section>
      <DoseList petId={petId} record={record} readOnly={readOnly || state === 'stopped'} />
      <StopCourseDialog
        open={stopOpen}
        petId={petId}
        record={record}
        onClose={() => {
          setStopOpen(false);
        }}
        onStopped={() => {
          setMessage(t('course.stopped'));
          heading.current?.focus();
        }}
      />
    </>
  );
}

function AppointmentSection({
  petId,
  record,
  readOnly,
}: Pick<RecordExtraSectionsProps, 'petId' | 'record' | 'readOnly'>): ReactElement {
  const { t } = useTranslation('records');
  const format = useUserFormat();
  const location = useLocation();
  const navigate = useNavigate();
  const { online } = useNetworkStatus();
  const today = useToday();
  const cancel = useCancelAppointment();
  // "Yes" on the dashboard and "Took place" on the calendar arrive with this router state (R-18).
  const requested =
    (location.state as { completeAppointment?: unknown } | null)?.completeAppointment === true;
  const [completeOpen, setCompleteOpen] = useState(requested && !readOnly);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [message, setMessage] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const time = typeof record.time === 'string' ? record.time : undefined;
  const planned = record.status === 'planned';
  const due = record.date <= today;
  const error = cancel.isError ? recordErrorState(cancel.error) : null;

  // One-shot: clear the history state so a reload does not reopen the form.
  useEffect(() => {
    if (requested)
      void navigate(location.pathname + location.search, { replace: true, state: null });
  }, [requested, location.pathname, location.search, navigate]);

  function closeCancel(): void {
    cancel.reset();
    setCancelOpen(false);
  }

  return (
    <section aria-labelledby="record-appointment" className="records-section records-appointment">
      <h2 id="record-appointment" ref={heading} tabIndex={-1}>
        {planned
          ? t('appointment.plannedFor', { date: format.formatDate(record.date), time: time ?? '' })
          : t(`status.visit.${record.status === 'cancelled' ? 'cancelled' : 'completed'}`)}
      </h2>
      <div role="status" className="records-course__live">
        {message ? <Alert tone="success">{message}</Alert> : null}
      </div>
      {readOnly || !planned ? null : (
        <>
          {due ? <p>{t('appointment.question')}</p> : null}
          <div className="page-actions">
            {due ? (
              <Button
                disabled={!online}
                onClick={() => {
                  setCompleteOpen(true);
                }}
              >
                {t('appointment.tookPlace')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              disabled={!online}
              onClick={() => {
                setCancelOpen(true);
              }}
            >
              {due ? t('appointment.didNotTakePlace') : t('appointment.cancel')}
            </Button>
            <Link
              to={`/app/pets/${encodeURIComponent(petId)}/records/${encodeURIComponent(record.recordId)}/edit`}
              className="ui-button ui-button--ghost"
            >
              {t('appointment.reschedule')}
            </Link>
          </div>
        </>
      )}
      <CompleteAppointmentDialog
        open={completeOpen}
        petId={petId}
        record={record}
        onClose={() => {
          setCompleteOpen(false);
        }}
        onCompleted={() => {
          setMessage(t('appointment.completed'));
          heading.current?.focus();
        }}
      />
      <Dialog
        open={cancelOpen}
        onClose={closeCancel}
        busy={cancel.isPending}
        title={t('appointment.cancelTitle')}
        description={t('appointment.cancelBody')}
        actions={
          <>
            <Button variant="secondary" disabled={cancel.isPending} onClick={closeCancel}>
              {t('appointment.keep')}
            </Button>
            <Button
              variant="danger"
              disabled={!online}
              loading={cancel.isPending}
              loadingLabel={t('form.saving')}
              onClick={() => {
                cancel.mutate(
                  { petId, recordId: record.recordId, version: record.version },
                  {
                    onSuccess: () => {
                      closeCancel();
                      setMessage(t('appointment.cancelled'));
                      heading.current?.focus();
                    },
                  },
                );
              }}
            >
              {t('appointment.cancelConfirm')}
            </Button>
          </>
        }
      >
        {error ? (
          <Alert tone="danger" role="alert">
            {error.kind === 'version_conflict' || error.kind === 'read_only'
              ? t('appointment.conflict')
              : t('appointment.cancelFailed')}
          </Alert>
        ) : null}
      </Dialog>
    </section>
  );
}

export function RecordExtraSections({
  petId,
  record,
  readOnly,
}: RecordExtraSectionsProps): ReactElement | null {
  // The appointment section stays mounted after "Yes" or "No" so its confirmation message and focus survive the
  // record turning `completed` or `cancelled`.
  const planned = record.category === 'visit' && record.status === 'planned';
  const [wasPlanned, setWasPlanned] = useState(planned);
  if (planned && !wasPlanned) setWasPlanned(true);
  if (record.category === 'medication')
    return <CourseSection petId={petId} record={record} readOnly={readOnly} />;
  if (record.category === 'visit' && (planned || wasPlanned))
    return <AppointmentSection petId={petId} record={record} readOnly={readOnly} />;
  return null;
}
