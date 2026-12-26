// Confirm that an appointment took place [US-028] [FR-077] (CL-10, R-18): the visit form PREFILLED from the appointment
// (date, time, type, vet, clinic, reason; all editable, date no later than today), then `complete` with `If-Match`.
// A 409 opens the shared conflict dialog (R-17). Server rules (`appointment_not_due`, `date_in_future`) show on the field.
import {
  CompleteAppointmentInputSchema,
  VISIT_TYPES,
  type RecordView,
} from '@truffe-pet-health/shared/api/records';
import { useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { recordErrorState, useCompleteAppointment } from '../../api/records.ts';
import { Alert, Button, Dialog, Select, TextField, TimeField } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../../pets/components/OfflineNote.tsx';
import { ConflictDialog } from './ConflictDialog.tsx';
import { conflictCurrent } from './conflict-current.ts';
import { useToday } from './useToday.ts';
import '../../styles/records.css';

export interface CompleteAppointmentDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called once the visit is recorded. */
  onCompleted: () => void;
  petId: string;
  record: RecordView;
}

interface Values {
  date: string;
  time: string;
  visitType: string;
  reason: string;
  vetName: string;
  clinic: string;
  notes: string;
}

type Errors = Partial<Record<keyof Values, string>>;

function text(record: RecordView, key: string): string {
  const value: unknown = (record as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

function prefill(record: RecordView, today: string): Values {
  return {
    date: record.date > today ? today : record.date,
    time: text(record, 'time'),
    visitType: text(record, 'visitType'),
    reason: text(record, 'reason'),
    vetName: text(record, 'vetName'),
    clinic: text(record, 'clinic'),
    notes: text(record, 'notes'),
  };
}

export function CompleteAppointmentDialog({
  open,
  onClose,
  onCompleted,
  petId,
  record,
}: CompleteAppointmentDialogProps): ReactElement {
  const { t } = useTranslation('records');
  const formId = useId();
  const today = useToday();
  const complete = useCompleteAppointment();
  // `null` = untouched: the fields show the appointment, so a refetched record keeps the form in step.
  const [edited, setEdited] = useState<Values | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [serverMessage, setServerMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState<RecordView | 'unreadable' | null>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const values = edited ?? prefill(record, today);

  const set = (patch: Partial<Values>): void => {
    setEdited({ ...values, ...patch });
  };
  const id = (name: keyof Values): string => `${formId}-${name}`;

  function body(): Record<string, string> {
    const out: Record<string, string> = { date: values.date, visitType: values.visitType };
    for (const key of ['time', 'reason', 'vetName', 'clinic', 'notes'] as const) {
      const v = values[key].trim();
      if (v) out[key] = v;
    }
    return out;
  }

  function send(version: number): void {
    setServerMessage(null);
    const found: Errors = {};
    if (values.date > today) found.date = t('appointment.dateInFuture');
    const parsed = CompleteAppointmentInputSchema.safeParse(body());
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === 'string' && key in values && !found[key as keyof Values])
          found[key as keyof Values] = t('form.serverError');
      }
    }
    setErrors(found);
    if (!parsed.success || Object.keys(found).length > 0) {
      firstRef.current?.focus();
      return;
    }
    complete.mutate(
      { petId, recordId: record.recordId, version, input: parsed.data },
      {
        onSuccess: () => {
          setConflict(null);
          close();
          onCompleted();
        },
        onError: (e) => {
          const state = recordErrorState(e);
          if (state.kind === 'version_conflict') {
            setConflict(conflictCurrent(e) ?? 'unreadable');
          } else if (state.kind === 'validation') {
            const code = state.issues[0]?.code;
            if (code === 'appointment_not_due') setServerMessage(t('appointment.notDue'));
            else if (code === 'date_in_future') setErrors({ date: t('appointment.dateInFuture') });
            else setServerMessage(t('appointment.failed'));
          } else if (state.kind === 'read_only') {
            setServerMessage(t('appointment.conflict'));
          } else {
            setServerMessage(t('appointment.failed'));
          }
        },
      },
    );
  }

  const offline = useOfflineAwareSubmit(() => {
    send(record.version);
  });

  function close(): void {
    complete.reset();
    setErrors({});
    setServerMessage(null);
    setEdited(null);
    onClose();
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={close}
        busy={complete.isPending}
        title={t('appointment.completeTitle')}
        description={t('appointment.completeBody')}
        initialFocusRef={firstRef}
        className="records-complete"
        actions={
          <>
            <Button variant="secondary" disabled={complete.isPending} onClick={close}>
              {t('form.cancel')}
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={offline.disabled}
              loading={complete.isPending}
              loadingLabel={t('form.saving')}
            >
              {t('appointment.complete')}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          noValidate
          className="records-complete__form"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            void offline.submit();
          }}
        >
          <div className="records-complete__row">
            <TextField
              ref={firstRef}
              id={id('date')}
              type="date"
              label={t('form.date')}
              requiredMarker="*"
              required
              max={today}
              value={values.date}
              error={errors.date}
              onChange={(e) => {
                set({ date: e.target.value });
              }}
            />
            <TimeField
              id={id('time')}
              label={t('form.timeOptional')}
              placeholder={t('form.timePlaceholder')}
              value={values.time}
              error={errors.time}
              onChange={(e) => {
                set({ time: e.target.value });
              }}
            />
          </div>
          <Select
            id={id('visitType')}
            label={t('form.visit.visitType')}
            requiredMarker="*"
            required
            value={values.visitType}
            error={errors.visitType}
            onChange={(e) => {
              set({ visitType: e.target.value });
            }}
          >
            <option value="">{t('form.choose')}</option>
            {VISIT_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`visitType.${type}`)}
              </option>
            ))}
          </Select>
          <div className="ui-field">
            <label htmlFor={id('reason')} className="ui-field__label">
              {t('form.visit.reason')}
            </label>
            <textarea
              id={id('reason')}
              className="ui-input records-textarea"
              maxLength={500}
              value={values.reason}
              onChange={(e) => {
                set({ reason: e.target.value });
              }}
            />
          </div>
          <div className="records-complete__row">
            <TextField
              id={id('vetName')}
              label={t('form.visit.vetName')}
              maxLength={120}
              autoComplete="off"
              value={values.vetName}
              error={errors.vetName}
              onChange={(e) => {
                set({ vetName: e.target.value });
              }}
            />
            <TextField
              id={id('clinic')}
              label={t('form.visit.clinic')}
              maxLength={120}
              autoComplete="off"
              value={values.clinic}
              error={errors.clinic}
              onChange={(e) => {
                set({ clinic: e.target.value });
              }}
            />
          </div>
        </form>
        <OfflineNote offline={offline.offline} />
        {serverMessage ? (
          <Alert tone="danger" role="alert">
            {serverMessage}
          </Alert>
        ) : null}
      </Dialog>
      <ConflictDialog
        open={open && conflict !== null}
        mine={body()}
        current={conflict && conflict !== 'unreadable' ? conflict : {}}
        busy={complete.isPending}
        onReload={() => {
          setConflict(null);
          close();
        }}
        onOverwrite={() => {
          if (conflict && conflict !== 'unreadable') {
            const version = conflict.version;
            setConflict(null);
            send(version);
          } else {
            setConflict(null);
            close();
          }
        }}
      />
    </>
  );
}
