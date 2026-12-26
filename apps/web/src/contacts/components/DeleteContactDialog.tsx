// Delete confirmation of a contact [US-058] [FR-174] (CL-19): "Records keep the vet name as text", warns when the
// contact is a primary vet, sends `If-Match` and reports a 409 conflict.
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { contactErrorState, useDeleteContact } from '../../api/contacts.ts';
import { Alert, Button, Dialog } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from '../../pets/components/OfflineNote.tsx';

export interface DeleteContactDialogProps {
  open: boolean;
  onClose: () => void;
  onDeleted: () => void;
  contactId: string;
  version: number;
  name: string;
  /** Names of the active pets whose primary vet this is. */
  primaryPetNames: readonly string[];
}

export function DeleteContactDialog({
  open,
  onClose,
  onDeleted,
  contactId,
  version,
  name,
  primaryPetNames,
}: DeleteContactDialogProps): ReactElement {
  const { t } = useTranslation('contacts');
  const remove = useDeleteContact();
  const [message, setMessage] = useState<string | null>(null);

  function confirm(): void {
    setMessage(null);
    remove.mutate(
      { contactId, version },
      {
        onSuccess: onDeleted,
        onError: (error) => {
          setMessage(
            contactErrorState(error).kind === 'version_conflict'
              ? t('form.conflict')
              : t('deleteDialog.failed'),
          );
        },
      },
    );
  }
  const offline = useOfflineAwareSubmit(confirm);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={remove.isPending}
      title={t('deleteDialog.title')}
      description={t('deleteDialog.body', { name })}
      actions={
        <>
          <Button variant="secondary" disabled={remove.isPending} onClick={onClose}>
            {t('deleteDialog.cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={offline.disabled}
            loading={remove.isPending}
            loadingLabel={t('deleteDialog.deleting')}
            onClick={() => {
              void offline.submit();
            }}
          >
            {t('deleteDialog.confirm')}
          </Button>
        </>
      }
    >
      {primaryPetNames.length > 0 ? (
        <p>{t('deleteDialog.primaryWarning', { petNames: primaryPetNames.join(', ') })}</p>
      ) : null}
      <OfflineNote offline={offline.offline} />
      <div role="alert">{message ? <Alert tone="danger">{message}</Alert> : null}</div>
    </Dialog>
  );
}
