// Skip an occurrence with an optional reason [US-035] [FR-095] [NFR-022]. Validation by the shared schema.
import { SkipInputSchema, type SkipInput } from '@truffe-pet-health/shared/api/reminders';
import { type ReactElement, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Dialog } from '../../components/ui/index.ts';

export interface SkipDialogProps {
  open: boolean;
  pending?: boolean;
  /** Translated server error, shown as an alert. */
  error?: string | null;
  /** `skip` is omitted when the reason is empty. */
  onSubmit: (skip: SkipInput | undefined) => void;
  onClose: () => void;
}

export function SkipDialog({
  open,
  pending = false,
  error,
  onSubmit,
  onClose,
}: SkipDialogProps): ReactElement {
  const { t } = useTranslation('reminders');
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const id = useId();
  const submit = (): void => {
    const trimmed = reason.trim();
    if (trimmed === '') {
      setInvalid(false);
      onSubmit(undefined);
      return;
    }
    const parsed = SkipInputSchema.safeParse({ reason: trimmed });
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
      title={t('skip.title')}
      description={t('skip.body')}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            {t('form.cancel')}
          </Button>
          <Button onClick={submit} loading={pending} loadingLabel={t('form.saving')}>
            {t('skip.submit')}
          </Button>
        </>
      }
    >
      <div className={['ui-field', invalid ? 'ui-field--error' : ''].filter(Boolean).join(' ')}>
        <label htmlFor={`${id}-reason`} className="ui-field__label">
          {t('skip.reason')}
        </label>
        <p id={`${id}-hint`} className="ui-field__hint">
          {t('skip.reasonHint')}
        </p>
        <textarea
          id={`${id}-reason`}
          className="ui-input"
          rows={3}
          value={reason}
          aria-invalid={invalid || undefined}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
        {invalid ? (
          <p className="ui-field__error" role="alert">
            {t('issue.too_long', { ns: 'errors' })}
          </p>
        ) : null}
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
    </Dialog>
  );
}
