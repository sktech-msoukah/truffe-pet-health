// Stop a medication course [US-027] [FR-074] (CL-08): the last day of treatment (from the first day to today) and an
// optional reason, sent with `If-Match`. Doses after that day leave the calendar; recorded doses stay. A 409 opens
// the shared conflict dialog (R-17). Texts the user types are never logged.
import { StopCourseInputSchema, type RecordView } from '@truffe-pet-health/shared/api/records';
import { useId, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { recordErrorState, useStopCourse } from '../../api/records.ts';
import { Alert, Button, Dialog, TextField } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../../pets/components/OfflineNote.tsx';
import { ConflictDialog } from './ConflictDialog.tsx';
import { conflictCurrent } from './conflict-current.ts';
import { useToday } from './useToday.ts';
import '../../styles/records.css';

export interface StopCourseDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called once the course is stopped (the record cache already holds the new version). */
  onStopped: () => void;
  petId: string;
  record: RecordView;
}

function startOf(record: RecordView): string {
  const start: unknown = (record as Record<string, unknown>).start;
  return typeof start === 'string' ? start : record.date;
}

export function StopCourseDialog({
  open,
  onClose,
  onStopped,
  petId,
  record,
}: StopCourseDialogProps): ReactElement {
  const { t } = useTranslation('records');
  const formId = useId();
  const today = useToday();
  const start = startOf(record);
  const stop = useStopCourse();
  const [stoppedOn, setStoppedOn] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<RecordView | 'unreadable' | null>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const value = stoppedOn ?? today;
  const error = stop.isError ? recordErrorState(stop.error) : null;

  function body(): { stoppedOn: string; reason?: string } {
    const trimmed = reason.trim();
    return { stoppedOn: value, ...(trimmed ? { reason: trimmed } : {}) };
  }

  function send(version: number): void {
    setFieldError(null);
    const input = body();
    const parsed = StopCourseInputSchema.safeParse(input);
    if (!parsed.success || value < start || value > today) {
      setFieldError(t('course.stopErrors.out_of_range'));
      dateRef.current?.focus();
      return;
    }
    stop.mutate(
      { petId, recordId: record.recordId, version, input: parsed.data },
      {
        onSuccess: () => {
          setConflict(null);
          close();
          onStopped();
        },
        onError: (e) => {
          const state = recordErrorState(e);
          if (state.kind === 'version_conflict') setConflict(conflictCurrent(e) ?? 'unreadable');
          else if (state.kind === 'validation') {
            const code = state.issues[0]?.code;
            setFieldError(
              code === 'stop_before_recorded_dose'
                ? t('course.stopErrors.stop_before_recorded_dose')
                : t('course.stopErrors.out_of_range'),
            );
            dateRef.current?.focus();
          }
        },
      },
    );
  }

  const offline = useOfflineAwareSubmit(() => {
    send(record.version);
  });

  function close(): void {
    stop.reset();
    setFieldError(null);
    setStoppedOn(null);
    setReason('');
    onClose();
  }

  const showPlain =
    error !== null && error.kind !== 'version_conflict' && error.kind !== 'validation';

  return (
    <>
      <Dialog
        open={open}
        onClose={close}
        busy={stop.isPending}
        title={t('course.stopTitle')}
        description={t('course.stopBody')}
        initialFocusRef={dateRef}
        actions={
          <>
            <Button variant="secondary" disabled={stop.isPending} onClick={close}>
              {t('course.keep')}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="danger"
              disabled={offline.disabled}
              loading={stop.isPending}
              loadingLabel={t('form.saving')}
            >
              {t('course.stopConfirm')}
            </Button>
          </>
        }
      >
        <form
          id={formId}
          noValidate
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            void offline.submit();
          }}
        >
          <TextField
            ref={dateRef}
            type="date"
            label={t('course.stoppedOnLabel')}
            requiredMarker="*"
            required
            min={start}
            max={today}
            value={value}
            error={fieldError ?? undefined}
            onChange={(e) => {
              setStoppedOn(e.target.value);
            }}
          />
          <div className="ui-field">
            <label htmlFor={`${formId}-reason`} className="ui-field__label">
              {t('course.stopReason')}
            </label>
            <textarea
              id={`${formId}-reason`}
              className="ui-input records-textarea"
              maxLength={200}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          </div>
        </form>
        <OfflineNote offline={offline.offline} />
        {showPlain ? (
          <Alert tone="danger" role="alert">
            {error.kind === 'read_only'
              ? t('course.stopErrors.readOnly')
              : t('course.stopErrors.failed')}
          </Alert>
        ) : null}
      </Dialog>
      <ConflictDialog
        open={open && conflict !== null}
        mine={{ stoppedOn: value, stopReason: reason.trim() }}
        current={
          conflict && conflict !== 'unreadable'
            ? ((conflict as unknown as { course?: Record<string, unknown> }).course ?? {})
            : {}
        }
        busy={stop.isPending}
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
