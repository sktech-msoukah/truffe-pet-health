// Delete confirmation of a document [US-043] [FR-118] (CL-11): "Delete '<title>'? Records linked to it keep their
// data." with "Delete" / "Cancel"; the focus starts on Cancel. Nothing is deleted before the confirmation.
import { useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Dialog } from '../../components/ui/index.ts';

export interface DeleteDocumentDialogProps {
  open: boolean;
  title: string;
  busy?: boolean;
  /** Translated error of the last attempt. */
  errorText?: string | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeleteDocumentDialog({
  open,
  title,
  busy = false,
  errorText,
  onCancel,
  onConfirm,
}: DeleteDocumentDialogProps): ReactElement {
  const { t } = useTranslation('documents');
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      busy={busy}
      title={t('delete.title')}
      description={t('delete.body', { title })}
      initialFocusRef={cancelRef}
      actions={
        <>
          <Button ref={cancelRef} variant="secondary" disabled={busy} onClick={onCancel}>
            {t('delete.cancel')}
          </Button>
          <Button
            variant="danger"
            loading={busy}
            loadingLabel={t('delete.deleting')}
            onClick={onConfirm}
          >
            {t('delete.confirm')}
          </Button>
        </>
      }
    >
      <div aria-live="polite">{errorText ? <Alert tone="danger">{errorText}</Alert> : null}</div>
    </Dialog>
  );
}
