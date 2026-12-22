// DISC-1 gate [US-014] [FR-031] [NFR-022]: the disclaimer text, acknowledged with "I understand"
// (recorded with its manifest seq) before any `/app` route.
import { type PendingAcceptanceView } from '@truffe-pet-health/shared/api/account';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useRecordAcceptances } from '../api/account.ts';
import { Alert, AuthCard, Button } from '../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';

export interface Disc1GateProps {
  /** The pending `disc1` item (carries the seq to record). */
  item: PendingAcceptanceView;
  onAccepted: () => void;
}

export function Disc1Gate({ item, onAccepted }: Disc1GateProps): ReactElement {
  const { t } = useTranslation('legal');
  const record = useRecordAcceptances();
  const [failed, setFailed] = useState(false);

  const acknowledge = async (): Promise<void> => {
    setFailed(false);
    try {
      await record.mutateAsync({ items: [{ docType: 'disc1', seq: item.seq }] });
      onAccepted();
    } catch {
      setFailed(true);
    }
  };
  const offline = useOfflineAwareSubmit(acknowledge);

  return (
    <AuthCard title={t('disc1Gate.title')} intro={t('disc1Gate.intro')}>
      <p>{t('disc1')}</p>
      <div role="status" aria-live="polite">
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
      </div>
      {failed ? <Alert tone="danger">{t('disc1Gate.failed')}</Alert> : null}
      <Button
        onClick={() => void offline.submit()}
        loading={record.isPending}
        loadingLabel={t('disc1Gate.acknowledge')}
        aria-disabled={offline.disabled || undefined}
      >
        {t('disc1Gate.acknowledge')}
      </Button>
    </AuthCard>
  );
}
