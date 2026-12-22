// Acceptance gate [US-013] [FR-029] [NFR-022]: lists the pending Terms / Privacy versions with a link to
// the document, "I accept" records them, "Continue in limited mode" declines (see `LimitedMode`).
import { type PendingAcceptanceView } from '@truffe-pet-health/shared/api/account';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useRecordAcceptances } from '../api/account.ts';
import { Alert, AuthCard, Button } from '../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../forms/useOfflineAwareSubmit.ts';

export interface AcceptanceGateProps {
  /** Pending documents of the session (`terms`, `privacy`; `disc1` is handled by `Disc1Gate`). */
  pending: readonly PendingAcceptanceView[];
  /** Called once the acceptances were recorded. */
  onAccepted: () => void;
  /** "Continue in limited mode". */
  onDecline: () => void;
}

export function AcceptanceGate({
  pending,
  onAccepted,
  onDecline,
}: AcceptanceGateProps): ReactElement {
  const { t } = useTranslation(['legal', 'errors']);
  const record = useRecordAcceptances();
  const [failed, setFailed] = useState(false);
  const items = pending.filter((p) => p.docType !== 'disc1');

  const accept = async (): Promise<void> => {
    setFailed(false);
    try {
      await record.mutateAsync({ items });
      onAccepted();
    } catch {
      setFailed(true);
    }
  };
  const offline = useOfflineAwareSubmit(accept);

  return (
    <AuthCard title={t('legal:acceptance.title')} intro={t('legal:acceptance.intro')}>
      <ul className="acceptance-list">
        {items.map((item) => {
          const terms = item.docType === 'terms';
          const title = terms ? t('legal:pages.terms.title') : t('legal:pages.privacy.title');
          return (
            <li key={item.docType}>
              <Link to={terms ? '/legal/terms' : '/legal/privacy'} target="_blank" rel="noopener">
                {t('legal:acceptance.openLink', { title })}
              </Link>{' '}
              <span>{t('legal:version.label', { version: item.seq })}</span>
            </li>
          );
        })}
      </ul>
      <div role="status" aria-live="polite">
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
      </div>
      {failed ? <Alert tone="danger">{t('legal:acceptance.failed')}</Alert> : null}
      <p>{t('legal:acceptance.declineHint')}</p>
      <Button
        onClick={() => void offline.submit()}
        loading={record.isPending}
        loadingLabel={t('legal:acceptance.accept')}
        aria-disabled={offline.disabled || undefined}
      >
        {t('legal:acceptance.accept')}
      </Button>
      <Button variant="secondary" onClick={onDecline} disabled={record.isPending}>
        {t('legal:acceptance.decline')}
      </Button>
    </AuthCard>
  );
}
