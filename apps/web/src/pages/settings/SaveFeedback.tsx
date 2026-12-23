// Status area shared by the preferences forms [US-008] [NFR-022]: offline, conflict (with reload),
// server error and success, announced politely.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button } from '../../components/ui/index.ts';

export interface SaveFeedbackProps {
  offlineMessage: string | null;
  conflict: boolean;
  serverError: string | null;
  savedMessage: string | null;
  onReload: () => void;
}

export function SaveFeedback({
  offlineMessage,
  conflict,
  serverError,
  savedMessage,
  onReload,
}: SaveFeedbackProps): ReactElement {
  const { t } = useTranslation('account');
  return (
    <div role="status" aria-live="polite">
      {offlineMessage ? <Alert tone="warning">{offlineMessage}</Alert> : null}
      {conflict ? (
        <Alert tone="danger">
          {t('preferences.conflict')}{' '}
          <Button variant="secondary" onClick={onReload}>
            {t('preferences.reload')}
          </Button>
        </Alert>
      ) : null}
      {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
      {savedMessage ? <Alert tone="success">{savedMessage}</Alert> : null}
    </div>
  );
}
