// Doses of a medication course [US-027] [FR-071] [FR-073] [FR-074] (CL-09): the dose states, "Given" and "Skipped" only
// where the server accepts them, "given at 08:14", the dosage verbatim with DISC-5. Marking reuses the 004 occurrence
// routes (`done` with an `Idempotency-Key`, `skip` with `If-Match`). A dose of a later day, or a later dose of today,
// offers no button: the server would answer `dose_in_future` / `dose_not_current`.
import { type Dose } from '@truffe-pet-health/shared/api/records';
import { useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { ApiClientError } from '../../api/client.ts';
import { dashboardKeys } from '../../api/dashboard.ts';
import {
  recordKeys,
  useDoses,
  type DoseList as DoseListData,
  type RecordView,
} from '../../api/records.ts';
import { useDoneOccurrence, useIdempotencyKey, useSkipOccurrence } from '../../api/reminders.ts';
import { addLocalDays } from '../../calendar/dates.ts';
import {
  Alert,
  Button,
  Disc5Notice,
  Skeleton,
  StatusBadge,
  UserText,
  type BadgeStatus,
} from '../../components/ui/index.ts';
import { useNetworkStatus } from '../../pwa/network-status.ts';
import { useToday } from './useToday.ts';
import '../../styles/records.css';

/** Days shown before and after today (the server answers at most 92 days). */
const DAYS_BEFORE = 13;
const DAYS_SPAN = 27;

const BADGE: Record<Dose['state'], BadgeStatus> = {
  given: 'done',
  skipped: 'skipped',
  due: 'due',
  upcoming: 'upcoming',
  not_recorded: 'overdue',
  cancelled: 'ended',
};

/**
 * Whether the server accepts "Given" / "Skipped" on this dose: a past day not recorded, the current dose, or an
 * earlier dose of today. Never a dose of a later day nor a later dose of today (`dose_in_future`, `dose_not_current`).
 */
export function canMarkDose(dose: Dose, today: string, currentSeq: number | undefined): boolean {
  if (dose.state === 'not_recorded') return true;
  if (dose.state !== 'due' && dose.state !== 'upcoming') return false;
  if (dose.dueDate > today) return false;
  if (dose.current === true) return true;
  return dose.state === 'due' && currentSeq !== undefined && dose.seq < currentSeq;
}

export interface DoseListProps {
  petId: string;
  record: RecordView;
  /** The pet is archived: no write action. */
  readOnly: boolean;
}

function startOf(record: RecordView): string | undefined {
  const start: unknown = (record as Record<string, unknown>).start;
  return typeof start === 'string' ? start : undefined;
}

export function DoseList({ petId, record, readOnly }: DoseListProps): ReactElement {
  const { t } = useTranslation('records');
  const tl = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const format = useUserFormat();
  const queryClient = useQueryClient();
  const { online } = useNetworkStatus();
  const today = useToday();
  const start = startOf(record);
  const from =
    start && start > addLocalDays(today, -DAYS_BEFORE) ? start : addLocalDays(today, -DAYS_BEFORE);
  const range = { from, to: addLocalDays(from, DAYS_SPAN) };
  const doses = useDoses(petId, record.recordId, range);
  const key = useIdempotencyKey();
  const done = useDoneOccurrence();
  const skip = useSkipOccurrence();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: recordKeys.dosesAll(petId, record.recordId) });
    void queryClient.invalidateQueries({ queryKey: recordKeys.detail(petId, record.recordId) });
    void queryClient.invalidateQueries({ queryKey: recordKeys.health(petId) });
    void queryClient.invalidateQueries({ queryKey: dashboardKeys.all });
  };
  const succeed = (text: string): void => {
    setBusyId(null);
    setMessage({ tone: 'success', text });
    refresh();
    // The buttons of the recorded dose disappear: keep the keyboard focus inside the section.
    heading.current?.focus();
  };
  const fail = (error: unknown): void => {
    setBusyId(null);
    refresh();
    let text = t('course.doseFailed');
    if (error instanceof ApiClientError) {
      const reason: unknown = error.details?.reason;
      if (error.code === 'RESOURCE_READ_ONLY' && reason === 'dose_in_future')
        text = t('course.dose.inFuture');
      else if (error.code === 'RESOURCE_READ_ONLY' && reason === 'dose_not_current')
        text = t('course.dose.notCurrent');
      else if (error.code === 'VERSION_CONFLICT') text = t('course.doseConflict');
    }
    setMessage({ tone: 'danger', text });
  };

  const markGiven = (dose: Dose): void => {
    setBusyId(dose.occurrenceId);
    setMessage(null);
    done.mutate(
      { occurrenceId: dose.occurrenceId, idempotencyKey: key.current() },
      {
        onSuccess: () => {
          key.renew();
          succeed(t('course.dose.markedGiven'));
        },
        onError: fail,
      },
    );
  };
  const markSkipped = (dose: Dose): void => {
    setBusyId(dose.occurrenceId);
    setMessage(null);
    skip.mutate(
      { occurrenceId: dose.occurrenceId, version: dose.version ?? 0 },
      {
        onSuccess: () => {
          succeed(t('course.dose.markedSkipped'));
        },
        onError: fail,
      },
    );
  };

  let body: ReactElement;
  if (doses.isPending) {
    body = <Skeleton size="list" label={t('course.dosesLoading')} />;
  } else if (doses.isError) {
    body = (
      <>
        <Alert tone="danger">{t('course.dosesError')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void doses.refetch();
          }}
        >
          {t('timeline.retry')}
        </Button>
      </>
    );
  } else {
    const list: DoseListData = doses.data;
    const currentSeq = list.items.find((d) => d.current === true)?.seq;
    body =
      list.items.length === 0 ? (
        <p>{t('course.dosesEmpty')}</p>
      ) : (
        <ul className="records-doses__list">
          {list.items.map((dose) => {
            const allowed = !readOnly && canMarkDose(dose, list.today, currentSeq);
            const busy = busyId === dose.occurrenceId;
            const when = {
              date: format.formatDate(dose.dueDate),
              time: dose.dueTime,
            };
            return (
              <li key={dose.occurrenceId} className="records-dose" data-state={dose.state}>
                <p className="records-dose__when">
                  <time dateTime={`${dose.dueDate}T${dose.dueTime}`}>
                    {when.date} {when.time}
                  </time>
                </p>
                <div className="records-dose__state">
                  <StatusBadge status={BADGE[dose.state]} label={tl(`course.dose.${dose.state}`)} />
                  {dose.state === 'given' && dose.completedAt ? (
                    <span>
                      {t('course.dose.givenAt', { time: format.formatTime(dose.completedAt) })}
                    </span>
                  ) : null}
                </div>
                {allowed ? (
                  <div className="records-dose__actions">
                    <Button
                      disabled={!online || (busyId !== null && !busy)}
                      loading={busy && done.isPending}
                      loadingLabel={t('form.saving')}
                      aria-label={t('course.dose.markGivenLabel', when)}
                      onClick={() => {
                        markGiven(dose);
                      }}
                    >
                      {t('course.dose.markGiven')}
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={!online || (busyId !== null && !busy)}
                      loading={busy && skip.isPending}
                      loadingLabel={t('form.saving')}
                      aria-label={t('course.dose.markSkippedLabel', when)}
                      onClick={() => {
                        markSkipped(dose);
                      }}
                    >
                      {t('course.dose.markSkipped')}
                    </Button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      );
    body = (
      <>
        <p className="records-doses__dosage">
          {t('detail.field.dosageText')}:{' '}
          <UserText className="records-dosage">{list.dosageText}</UserText>
        </p>
        <Disc5Notice label={t('course.dosesTitle')}>{t('disc5')}</Disc5Notice>
        {body}
      </>
    );
  }

  return (
    <section aria-labelledby="record-doses" className="records-section records-doses">
      <h2 id="record-doses" ref={heading} tabIndex={-1}>
        {t('course.dosesTitle')}
      </h2>
      <div role="status" className="records-doses__live">
        {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      </div>
      {body}
    </section>
  );
}
