// Keyboard reschedule [US-032] [FR-088] [NFR-022]: native date and time inputs. This is the accessible
// alternative to drag and drop (WCAG 2.1.1).
import {
  RescheduleInputSchema,
  type RescheduleInput,
} from '@truffe-pet-health/shared/api/reminders';
import { type KeyboardEvent, type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Dialog, TextField } from '../../components/ui/index.ts';

export interface RescheduleDialogProps {
  open: boolean;
  /** Current due date `YYYY-MM-DD` and optional time `HH:mm`. */
  dueDate: string;
  dueTime?: string | null;
  pending?: boolean;
  error?: string | null;
  onSubmit: (input: RescheduleInput) => void;
  onClose: () => void;
}

export function RescheduleDialog({
  open,
  dueDate,
  dueTime,
  pending = false,
  error,
  onSubmit,
  onClose,
}: RescheduleDialogProps): ReactElement {
  const { t } = useTranslation('reminders');
  const [date, setDate] = useState(dueDate);
  const [time, setTime] = useState(dueTime ?? '');
  const [invalid, setInvalid] = useState(false);
  const onEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    submit();
  };
  const submit = (): void => {
    const parsed = RescheduleInputSchema.safeParse({
      dueDate: date,
      dueTime: time === '' ? null : time,
    });
    if (!parsed.success) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onSubmit(parsed.data);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={pending}
      title={t('reschedule.title')}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            {t('form.cancel')}
          </Button>
          <Button onClick={submit} loading={pending} loadingLabel={t('form.saving')}>
            {t('reschedule.submit')}
          </Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <TextField
          type="date"
          onKeyDown={onEnter}
          label={t('reschedule.dueDate')}
          value={date}
          required
          error={invalid ? t('issue.required', { ns: 'errors' }) : undefined}
          onChange={(event) => {
            setDate(event.target.value);
          }}
        />
        <TextField
          type="time"
          onKeyDown={onEnter}
          label={t('reschedule.dueTime')}
          hint={t('form.dueTimeHint')}
          value={time}
          onChange={(event) => {
            setTime(event.target.value);
          }}
        />
      </form>
      {error ? <Alert tone="danger">{error}</Alert> : null}
    </Dialog>
  );
}
