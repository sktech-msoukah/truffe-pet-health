// Support action confirmation [US-065] [FR-192] [FR-195] [NFR-022]: reason required, attestation
// checkboxes for the MFA reset and the deletion, destructive styling.
import {
  AdminDeletionRequestSchema,
  MfaResetRequestSchema,
  ReasonOnlySchema,
} from '@truffe-pet-health/shared/api/admin';
import { useId, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useAdminUserAction, type AdminUserAction } from '../api/admin.ts';
import { Alert, Button, Checkbox, Dialog, TextField } from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';
import { actionLabel, type Translate } from './labels.ts';

export interface ActionDialogProps {
  /** `null` keeps the dialog closed. */
  action: AdminUserAction | null;
  userId: string;
  onClose: () => void;
  /** Called after the server accepted the action. */
  onDone: (action: AdminUserAction) => void;
}

const DESTRUCTIVE: readonly AdminUserAction[] = ['disable', 'mfa-reset', 'deletion'];

export function ActionDialog({ action, userId, onClose, onDone }: ActionDialogProps): ReactElement {
  const { t } = useTranslation(['admin', 'errors']);
  const formId = useId();
  const mutation = useAdminUserAction(action ?? 'disable');
  const [reason, setReason] = useState('');
  const [attested, setAttested] = useState(false);
  const [reasonError, setReasonError] = useState(false);
  const [attestError, setAttestError] = useState(false);
  const needsAttestation = action === 'mfa-reset' || action === 'deletion';
  const destructive = action !== null && DESTRUCTIVE.includes(action);

  function close(): void {
    setReason('');
    setAttested(false);
    setReasonError(false);
    setAttestError(false);
    mutation.reset();
    onClose();
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    if (action === null) return;
    const body =
      action === 'mfa-reset'
        ? { reason, emailControlVerified: attested }
        : action === 'deletion'
          ? { reason, requestFromAccountEmail: attested }
          : { reason };
    const schema =
      action === 'mfa-reset'
        ? MfaResetRequestSchema
        : action === 'deletion'
          ? AdminDeletionRequestSchema
          : ReasonOnlySchema;
    const parsed = schema.safeParse(body);
    setReasonError(!ReasonOnlySchema.safeParse({ reason }).success);
    setAttestError(needsAttestation && !attested);
    if (!parsed.success) return;
    mutation.mutate(
      { userId, body: parsed.data },
      {
        onSuccess: () => {
          const done = action;
          close();
          onDone(done);
        },
      },
    );
  }

  const label = action ? actionLabel(t as unknown as Translate, action) : '';
  return (
    <Dialog
      open={action !== null}
      onClose={close}
      busy={mutation.isPending}
      title={t('admin:reason.dialogTitle', { action: label })}
      description={destructive ? t('admin:reason.destructive') : undefined}
      actions={
        <>
          <Button variant="secondary" onClick={close} disabled={mutation.isPending}>
            {t('admin:reason.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant={destructive ? 'danger' : 'primary'}
            loading={mutation.isPending}
            loadingLabel={t('admin:reason.working')}
          >
            {t('admin:reason.confirm')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={onSubmit} className="form">
        <TextField
          label={t('admin:reason.label')}
          hint={t('admin:reason.hint')}
          name="reason"
          autoComplete="off"
          value={reason}
          maxLength={500}
          onChange={(event) => setReason(event.target.value)}
          error={reasonError ? t('admin:reason.required') : undefined}
          required
        />
        {needsAttestation ? (
          <Checkbox
            label={
              action === 'mfa-reset'
                ? t('admin:reason.attestMfa')
                : t('admin:reason.attestDeletion')
            }
            checked={attested}
            onChange={(event) => setAttested(event.target.checked)}
            error={attestError ? t('admin:reason.attestRequired') : undefined}
          />
        ) : null}
        <div aria-live="polite">
          {mutation.isError ? <Alert tone="danger">{errorText(t, mutation.error)}</Alert> : null}
        </div>
      </form>
    </Dialog>
  );
}
