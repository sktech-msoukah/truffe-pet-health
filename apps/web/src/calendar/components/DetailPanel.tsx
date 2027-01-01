// Detail panel of a calendar item [US-032] [US-034] [US-035] [FR-086] [FR-088] [FR-093] [FR-094] [FR-095]
// [FR-096] [FR-097] [NFR-022]: a focus-trapped modal dialog (native <dialog>, focus returns to the opener on close)
// showing the occurrence and the actions the server allows (`actions`) in its current state.
import { type DoneResult, type OccurrenceDetail } from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { usePet } from '../../api/pets.ts';
import { recordErrorState, useCancelAppointment, useRecord } from '../../api/records.ts';
import {
  reminderErrorState,
  useCancelReminder,
  useDeleteReminder,
  useDoneOccurrence,
  useIdempotencyKey,
  useOccurrence,
  useRescheduleOccurrence,
  useSkipOccurrence,
  useSnoozeOccurrence,
  useUnsnoozeOccurrence,
} from '../../api/reminders.ts';
import {
  Alert,
  Button,
  DescriptionList,
  Dialog,
  Disc5Notice,
  UserText,
  type DescriptionItem,
} from '../../components/ui/index.ts';
import { RescheduleDialog } from './RescheduleDialog.tsx';
import { ScopeDialog, type EditScope } from './ScopeDialog.tsx';
import { SkipDialog } from './SkipDialog.tsx';
import { SnoozeMenu } from './SnoozeMenu.tsx';

export interface DetailPanelProps {
  occurrenceId: string;
  onClose: () => void;
}

type Sub = 'reschedule' | 'skip' | 'scope' | 'cancel' | 'delete' | 'cancel_appointment' | null;

function OfferAlert({
  offer,
  onAccept,
  onDecline,
}: {
  offer: NonNullable<DoneResult['recordPrefill']>;
  onAccept: () => void;
  onDecline: () => void;
}): ReactElement {
  const { t } = useTranslation('reminders');
  const format = useUserFormat();
  const pet = usePet(offer.petId);
  return (
    <Alert tone="info" title={t('done.offer.title')}>
      <p>
        {t('done.offer.body', {
          title: offer.title,
          petName: pet.data?.pet.name ?? '',
          date: format.formatDate(offer.date),
        })}
      </p>
      <div className="detail-actions">
        <Button onClick={onAccept}>{t('done.offer.accept')}</Button>
        <Button variant="secondary" onClick={onDecline}>
          {t('done.offer.decline')}
        </Button>
      </div>
    </Alert>
  );
}

function PetName({ petId }: { petId: string }): ReactElement | null {
  const pet = usePet(petId);
  return pet.data ? <UserText>{pet.data.pet.name}</UserText> : null;
}

export function DetailPanel({ occurrenceId, onClose }: DetailPanelProps): ReactElement {
  const { t } = useTranslation('calendar');
  const { t: tr } = useTranslation('reminders');
  const { t: tRecords } = useTranslation('records');
  const format = useUserFormat();
  const navigate = useNavigate();
  const query = useOccurrence(occurrenceId);
  const [sub, setSub] = useState<Sub>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offer, setOffer] = useState<DoneResult['recordPrefill']>(null);
  const opener = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(
    () => () => {
      // The panel unmounts on close: give the focus back to the item that opened it.
      if (opener.current?.isConnected) opener.current.focus();
    },
    [],
  );
  const doneKey = useIdempotencyKey();
  const done = useDoneOccurrence();
  const snooze = useSnoozeOccurrence();
  const unsnooze = useUnsnoozeOccurrence();
  const skip = useSkipOccurrence();
  const reschedule = useRescheduleOccurrence();
  const cancelAppointment = useCancelAppointment();

  const failure = (e: unknown): string => {
    const state = reminderErrorState(e);
    if (state.kind === 'version_conflict') return tr('actionConflict');
    if (state.kind === 'read_only') return t('drag.readOnly');
    if (state.kind === 'not_found') return t('detail.notFound');
    return tr('actionFailed');
  };
  const run = (
    mutate: (options: { onSuccess: () => void; onError: (e: Error) => void }) => void,
    success: string,
    after?: () => void,
  ): void => {
    setError(null);
    mutate({
      onSuccess: () => {
        setMessage(success);
        setSub(null);
        after?.();
      },
      onError: (e) => {
        setError(failure(e));
      },
    });
  };

  const detail: OccurrenceDetail | undefined = query.data;
  const occ = detail?.occurrence;
  const version = occ ? (occ.projected ? 0 : occ.version) : 0;
  const has = (action: OccurrenceDetail['actions'][number]): boolean =>
    detail?.actions.includes(action) ?? false;

  const goEdit = (scope?: EditScope): void => {
    if (!occ) return;
    const params = new URLSearchParams({ occurrence: occ.occurrenceId });
    if (scope) params.set('scope', scope);
    void navigate(`/app/reminders/${occ.seriesId}/edit?${params.toString()}`);
  };

  const kind = detail?.series.kind ?? 'reminder';
  const managed = kind === 'dose' || kind === 'appointment';
  // The health record behind the item (005): the summary of the detail, else the series' source record.
  const recordId = detail?.record?.recordId ?? detail?.series.sourceRecordId ?? undefined;
  const wantsRecord = has('cancel_appointment') || kind === 'appointment';
  const appointmentRecord = useRecord(occ?.petId ?? '', wantsRecord ? recordId : undefined);

  const openRecord = (): void => {
    if (!occ || !recordId) return;
    void navigate(`/app/pets/${occ.petId}/records/${recordId}`);
  };
  const appointmentFailure = (e: unknown): string => {
    const state = recordErrorState(e);
    if (state.kind === 'version_conflict') return tr('actionConflict');
    if (state.kind === 'read_only') return t('drag.readOnly');
    if (state.kind === 'not_found') return t('detail.notFound');
    return tr('actionFailed');
  };
  const afterAppointment = (text: string): void => {
    setMessage(text);
    setSub(null);
    void query.refetch();
  };
  // CL-10 / R-18: "Took place" opens the visit completion form, prefilled on the record page, to confirm.
  const tookPlace = (): void => {
    if (!occ || !recordId) return;
    void navigate(`/app/pets/${occ.petId}/records/${recordId}`, {
      state: { completeAppointment: true },
    });
  };
  const confirmCancelAppointment = (): void => {
    const rec = appointmentRecord.data;
    if (!occ || !rec) return;
    setError(null);
    cancelAppointment.mutate(
      { petId: occ.petId, recordId: rec.recordId, version: rec.version },
      {
        onSuccess: () => {
          afterAppointment(tRecords('appointment.cancelled'));
        },
        onError: (e) => {
          setSub(null);
          setError(appointmentFailure(e));
        },
      },
    );
  };

  let body: ReactElement;
  if (query.isPending) {
    body = <p role="status">{t('loading')}</p>;
  } else if (query.isError || !detail || !occ) {
    const notFound = reminderErrorState(query.error).kind === 'not_found';
    body = (
      <>
        <Alert tone="danger">{notFound ? t('detail.notFound') : t('error')}</Alert>
        {notFound ? null : (
          <Button
            variant="secondary"
            onClick={() => {
              void query.refetch();
            }}
          >
            {t('retry')}
          </Button>
        )}
      </>
    );
  } else {
    const dosageText = kind === 'dose' ? detail.record?.dosageText : undefined;
    const items: DescriptionItem[] = [
      { key: 'title', term: t('detail.title'), description: <UserText>{occ.title}</UserText> },
      { key: 'pet', term: t('detail.pet'), description: <PetName petId={occ.petId} /> },
      { key: 'category', term: t('detail.category'), description: t(`category.${occ.category}`) },
      ...(kind === 'dose' || kind === 'appointment'
        ? [{ key: 'kind', term: t('detail.kindLabel'), description: t(`kind.${kind}`) }]
        : []),
      // 010 (CL-22): trip reminders say what they are, and lead to the checklist.
      ...(kind === 'trip' || kind === 'trip_deadline'
        ? [
            {
              key: 'kind',
              term: t('detail.kindLabel'),
              description: t(kind === 'trip' ? 'trip.kind' : 'trip.deadlineReminder'),
            },
          ]
        : []),
      ...(dosageText
        ? [
            {
              key: 'dosage',
              term: t('detail.dosage'),
              description: <UserText>{dosageText}</UserText>,
            },
          ]
        : []),
      { key: 'due', term: t('detail.due'), description: format.formatDate(occ.dueDate) },
      ...(occ.dueTime ? [{ key: 'time', term: t('detail.time'), description: occ.dueTime }] : []),
      { key: 'state', term: t('detail.state'), description: tr(`state.${occ.state}`) },
      ...(occ.snoozed && occ.snoozedUntil
        ? [
            {
              key: 'snoozed',
              term: tr('snooze.title'),
              description: t('item.snoozedUntil', { date: format.formatDate(occ.snoozedUntil) }),
            },
          ]
        : []),
      ...(detail.series.recurring
        ? [{ key: 'recurrence', term: t('detail.recurrence'), description: t('item.recurring') }]
        : []),
      {
        key: 'notes',
        term: t('detail.notes'),
        description: occ.notes ? <UserText>{occ.notes}</UserText> : t('detail.noNotes'),
      },
    ];
    const appointmentData = appointmentRecord.data as
      (Record<string, unknown> & { vetContact?: { clinicName?: string } }) | undefined;
    const clinicRaw = appointmentData?.vetContact?.clinicName ?? appointmentData?.clinic;
    const clinic = kind === 'appointment' && typeof clinicRaw === 'string' ? clinicRaw : '';
    if (clinic) {
      items.splice(
        items.findIndex((i) => i.key === 'state'),
        0,
        {
          key: 'clinic',
          term: tRecords('form.visit.clinic'),
          description: <UserText>{clinic}</UserText>,
        },
      );
    }
    const busy = done.isPending || snooze.isPending || unsnooze.isPending;
    body = (
      <>
        {occ.projected ? <p className="ui-field__hint">{t('detail.projectedHint')}</p> : null}
        {managed ? <p className="ui-field__hint">{t(`managed.${kind}`)}</p> : null}
        <DescriptionList items={items} />
        {(kind === 'trip' || kind === 'trip_deadline') && detail.series.sourceTripId ? (
          <p>
            <Link to={`/app/trips/${encodeURIComponent(detail.series.sourceTripId)}`}>
              {t('trip.openChecklist')}
            </Link>
          </p>
        ) : null}
        {dosageText ? (
          <Disc5Notice label={t('detail.dosage')}>{tRecords('disc5')}</Disc5Notice>
        ) : null}
        <div role="group" aria-label={t('detail.actionsLabel')} className="detail-actions">
          {has('done') ? (
            <Button
              loading={done.isPending}
              loadingLabel={tr('done.submitting')}
              onClick={() => {
                setError(null);
                done.mutate(
                  { occurrenceId, idempotencyKey: doneKey.current() },
                  {
                    onSuccess: (result) => {
                      doneKey.renew();
                      setMessage(
                        kind === 'dose'
                          ? tr('done.success')
                          : result.next
                            ? `${tr('done.success')} ${tr('done.next', { date: format.formatDate(result.next.dueDate) })}`
                            : `${tr('done.success')} ${tr('done.ended')}`,
                      );
                      if (result.recordPrefill) setOffer(result.recordPrefill);
                    },
                    onError: (e) => {
                      setError(failure(e));
                    },
                  },
                );
              }}
            >
              {kind === 'dose' ? t('detail.actions.given') : t('detail.actions.done')}
            </Button>
          ) : null}
          {has('snooze') ? (
            <SnoozeMenu
              onSnooze={(input) => {
                run(
                  (o) => {
                    snooze.mutate({ occurrenceId, version, snooze: input }, o);
                  },
                  tr('snooze.success', {
                    date: format.formatDate('until' in input ? input.until : occ.dueDate),
                  }),
                );
              }}
            />
          ) : null}
          {has('unsnooze') ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                run((o) => {
                  unsnooze.mutate({ occurrenceId, version }, o);
                }, tr('snooze.unsnoozed'));
              }}
            >
              {t('detail.actions.unsnooze')}
            </Button>
          ) : null}
          {has('skip') ? (
            <Button
              variant="secondary"
              loading={kind === 'dose' && skip.isPending}
              loadingLabel={tr('form.saving')}
              onClick={() => {
                setError(null);
                if (kind === 'dose') {
                  run((o) => {
                    skip.mutate({ occurrenceId, version }, o);
                  }, tr('skip.success'));
                } else setSub('skip');
              }}
            >
              {kind === 'dose' ? t('detail.actions.skipped') : t('detail.actions.skip')}
            </Button>
          ) : null}
          {has('reschedule') ? (
            <Button
              variant="secondary"
              onClick={() => {
                setError(null);
                setSub('reschedule');
              }}
            >
              {t('detail.actions.reschedule')}
            </Button>
          ) : null}
          {has('edit') ? (
            <Button
              variant="secondary"
              onClick={() => {
                if (detail.series.recurring) setSub('scope');
                else goEdit();
              }}
            >
              {t('detail.actions.edit')}
            </Button>
          ) : null}
          {(has('open_record') || has('open_course')) && occ.petId && recordId ? (
            <Button variant="secondary" onClick={openRecord}>
              {kind === 'appointment'
                ? t('detail.actions.openAppointment')
                : kind === 'dose'
                  ? t('detail.actions.openCourse')
                  : t('detail.actions.openRecord')}
            </Button>
          ) : null}
          {has('complete_appointment') ? (
            <Button onClick={tookPlace}>{t('detail.actions.tookPlace')}</Button>
          ) : null}
          {has('cancel_appointment') ? (
            <Button
              variant="secondary"
              disabled={appointmentRecord.isPending}
              onClick={() => {
                setError(null);
                setSub('cancel_appointment');
              }}
            >
              {t('detail.actions.didNotTakePlace')}
            </Button>
          ) : null}
          {has('cancel_series') ? (
            <Button
              variant="secondary"
              onClick={() => {
                setError(null);
                setSub('cancel');
              }}
            >
              {t('detail.actions.cancelSeries')}
            </Button>
          ) : null}
          {has('delete_series') ? (
            <Button
              variant="danger"
              onClick={() => {
                setError(null);
                setSub('delete');
              }}
            >
              {t('detail.actions.deleteSeries')}
            </Button>
          ) : null}
        </div>
        {offer ? (
          <OfferAlert
            offer={offer}
            onAccept={() => {
              void navigate(`/app/pets/${offer.petId}/records/new`, { state: { prefill: offer } });
            }}
            onDecline={() => {
              setOffer(null);
            }}
          />
        ) : null}
        <Dialog
          open={sub === 'cancel_appointment'}
          onClose={() => {
            setSub(null);
          }}
          busy={cancelAppointment.isPending}
          title={tRecords('appointment.cancelTitle')}
          description={tRecords('appointment.cancelBody')}
          actions={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setSub(null);
                }}
                disabled={cancelAppointment.isPending}
              >
                {tRecords('appointment.keep')}
              </Button>
              <Button
                variant="danger"
                onClick={confirmCancelAppointment}
                loading={cancelAppointment.isPending}
                loadingLabel={tr('form.saving')}
              >
                {tRecords('appointment.cancelConfirm')}
              </Button>
            </>
          }
        >
          {error && sub === 'cancel_appointment' ? <Alert tone="danger">{error}</Alert> : null}
        </Dialog>
        <SkipDialog
          open={sub === 'skip'}
          pending={skip.isPending}
          error={sub === 'skip' ? error : null}
          onClose={() => {
            setSub(null);
          }}
          onSubmit={(input) => {
            run((o) => {
              skip.mutate({ occurrenceId, version, ...(input ? { skip: input } : {}) }, o);
            }, tr('skip.success'));
          }}
        />
        <RescheduleDialog
          key={`${occ.dueDate}-${occ.dueTime ?? ''}`}
          open={sub === 'reschedule'}
          dueDate={occ.dueDate}
          dueTime={occ.dueTime ?? null}
          pending={reschedule.isPending}
          error={sub === 'reschedule' ? error : null}
          onClose={() => {
            setSub(null);
          }}
          onSubmit={(input) => {
            run(
              (o) => {
                reschedule.mutate({ occurrenceId, version, reschedule: input }, o);
              },
              tr('reschedule.success', { date: format.formatDate(input.dueDate) }),
            );
          }}
        />
        <ScopeDialog
          open={sub === 'scope'}
          onClose={() => {
            setSub(null);
          }}
          onChoose={(scope) => {
            setSub(null);
            goEdit(scope);
          }}
        />
        <SeriesConfirm
          mode={sub === 'cancel' || sub === 'delete' ? sub : null}
          seriesId={occ.seriesId}
          version={detail.series.version}
          onClose={() => {
            setSub(null);
          }}
          onDone={(text) => {
            setSub(null);
            setMessage(text);
          }}
          onClosePanel={onClose}
        />
      </>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      busy={done.isPending || skip.isPending || reschedule.isPending}
      title={t('detail.title')}
      className="detail-panel"
      actions={
        <Button variant="secondary" onClick={onClose}>
          {t('detail.close')}
        </Button>
      }
    >
      <div aria-live="polite">{message ? <Alert tone="success">{message}</Alert> : null}</div>
      {error && sub === null ? <Alert tone="danger">{error}</Alert> : null}
      {body}
    </Dialog>
  );
}

interface SeriesConfirmProps {
  mode: 'cancel' | 'delete' | null;
  seriesId: string;
  version: number;
  onClose: () => void;
  onDone: (message: string) => void;
  onClosePanel: () => void;
}

/** Confirmation of "Cancel reminder" (history kept) and "Delete reminder" (FR-097). */
function SeriesConfirm({
  mode,
  seriesId,
  version,
  onClose,
  onDone,
  onClosePanel,
}: SeriesConfirmProps): ReactElement {
  const { t } = useTranslation('reminders');
  const cancel = useCancelReminder(seriesId);
  const del = useDeleteReminder(seriesId);
  const [failed, setFailed] = useState(false);
  const key = mode === 'delete' ? 'deleteSeries' : 'cancelSeries';
  const pending = cancel.isPending || del.isPending;
  const confirm = (): void => {
    setFailed(false);
    const callbacks = {
      onSuccess: () => {
        onDone(t(`${key}.success`));
        if (mode === 'delete') onClosePanel();
      },
      onError: () => {
        setFailed(true);
      },
    };
    if (mode === 'delete') del.mutate({ version }, callbacks);
    else cancel.mutate({ version }, callbacks);
  };
  return (
    <Dialog
      open={mode !== null}
      onClose={onClose}
      busy={pending}
      title={t(`${key}.title`)}
      description={t(`${key}.body`)}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            {t(`${key}.keep`)}
          </Button>
          <Button
            variant="danger"
            onClick={confirm}
            loading={pending}
            loadingLabel={t('form.saving')}
          >
            {t(`${key}.confirm`)}
          </Button>
        </>
      }
    >
      {failed ? <Alert tone="danger">{t('actionFailed')}</Alert> : null}
    </Dialog>
  );
}
