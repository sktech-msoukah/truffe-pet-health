// Scope choice before editing a recurring reminder [US-032] [FR-088] [NFR-022] (CL-09): this occurrence only,
// or this and the following ones.
import { type ReactElement, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, SegmentedControl } from '../../components/ui/index.ts';

export type EditScope = 'this' | 'following';

export interface ScopeDialogProps {
  open: boolean;
  onChoose: (scope: EditScope) => void;
  onClose: () => void;
}

/** Native radio group in a focus-trapped dialog; "This occurrence only" is preselected. */
export function ScopeDialog({ open, onChoose, onClose }: ScopeDialogProps): ReactElement {
  const { t } = useTranslation('reminders');
  const [scope, setScope] = useState<EditScope>('this');
  const name = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('scope.title')}
      description={t('scope.body')}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('scope.cancel')}
          </Button>
          <Button
            onClick={() => {
              onChoose(scope);
            }}
          >
            {t('scope.confirm')}
          </Button>
        </>
      }
    >
      <SegmentedControl<EditScope>
        legend={t('scope.title')}
        name={name}
        value={scope}
        onChange={setScope}
        options={[
          { value: 'this', label: t('scope.this') },
          { value: 'following', label: t('scope.following') },
        ]}
      />
    </Dialog>
  );
}
