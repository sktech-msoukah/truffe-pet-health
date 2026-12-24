// Typed-name deletion of 003 [US-022] [FR-055] [NFR-022]: the confirm button stays disabled until the
// typed text equals the pet's name; the request is a 202, after which the pet is gone from every list.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useDeletePet } from '../../api/pets.ts';
import { Alert, Button, ConfirmByTyping, Dialog } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { OfflineNote } from './OfflineNote.tsx';

export interface DeletePetDialogProps {
  open: boolean;
  petId: string;
  name: string;
  onClose: () => void;
  /** Called once the deletion was accepted. */
  onDeleted: () => void;
}

export function DeletePetDialog({
  open,
  petId,
  name,
  onClose,
  onDeleted,
}: DeletePetDialogProps): ReactElement {
  const { t } = useTranslation('pets');
  const del = useDeletePet(petId);
  const offline = useOfflineAwareSubmit(() => {
    del.mutate(name, { onSuccess: onDeleted });
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={del.isPending}
      title={t('delete.title', { name })}
      description={t('delete.warning', { name })}
      actions={
        <Button variant="secondary" onClick={onClose} disabled={del.isPending}>
          {t('delete.cancel')}
        </Button>
      }
    >
      <ConfirmByTyping
        label={t('delete.confirmLabel', { name })}
        hint={t('delete.confirmHint')}
        expected={name}
        confirmLabel={t('delete.confirm')}
        matchStatus={t('delete.confirm')}
        mismatchStatus={t('delete.mismatch')}
        loading={del.isPending}
        loadingLabel={t('delete.inProgress')}
        disabled={offline.disabled}
        onConfirm={() => {
          void offline.submit();
        }}
      />
      <OfflineNote offline={offline.offline} />
      {del.isError ? <Alert tone="danger">{t('delete.failed')}</Alert> : null}
    </Dialog>
  );
}
