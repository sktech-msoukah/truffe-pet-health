// Identification number mismatch of a group [US-048] [FR-132] [FR-136] (CL-15): the number on the document differs from
// the number of the assigned pet. The user chooses: assign the group to the pet that has this number, create a new pet,
// or keep the pet and correct its number at confirm. The choice is saved with `PATCH /v1/imports/{importId}`; confirm
// stays blocked until every mismatch is resolved. The dialog is modal and opens on the first choice.
import { useRef, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, UserText } from '../../components/ui/index.ts';

export type MismatchResolution = 'assign_other' | 'new_pet' | 'confirm_correction';

export interface MismatchDialogProps {
  open: boolean;
  /** Name of the pet the group is assigned to. */
  targetName: string;
  /** Name of the other pet that has the document number, when there is one. */
  otherName?: string | undefined;
  /** Last characters of the two numbers (never the whole number). */
  targetSuffix: string;
  documentSuffix: string;
  busy?: boolean;
  onResolve: (resolution: MismatchResolution) => void;
  onClose: () => void;
}

export function MismatchDialog({
  open,
  targetName,
  otherName,
  targetSuffix,
  documentSuffix,
  busy = false,
  onResolve,
  onClose,
}: MismatchDialogProps): ReactElement {
  const { t } = useTranslation('imports');
  const first = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={busy}
      title={t('mismatch.title')}
      description={t('mismatch.body', { name: targetName })}
      initialFocusRef={first}
      className="imports-mismatch"
      actions={
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t('actions.close')}
        </Button>
      }
    >
      <p className="imports-mismatch__numbers">
        <UserText>{`${targetName}: …${targetSuffix} / …${documentSuffix}`}</UserText>
      </p>
      <div className="imports-mismatch__choices">
        {otherName ? (
          <Button
            ref={first}
            disabled={busy}
            onClick={() => {
              onResolve('assign_other');
            }}
          >
            {t('mismatch.assignOther', { name: otherName })}
          </Button>
        ) : null}
        <Button
          ref={otherName ? undefined : first}
          variant="secondary"
          disabled={busy}
          onClick={() => {
            onResolve('new_pet');
          }}
        >
          {t('mismatch.newPet')}
        </Button>
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            onResolve('confirm_correction');
          }}
        >
          {t('mismatch.confirmCorrection', { name: targetName })}
        </Button>
      </div>
      <p className="imports-mismatch__hint">{t('mismatch.correctionHint', { name: targetName })}</p>
    </Dialog>
  );
}
