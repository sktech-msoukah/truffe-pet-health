// Export section of Privacy settings [US-010] [FR-020] [FR-021] [FR-022] [NFR-022]: request (offline-aware),
// status list (dates in the account zone), 429 retry time, download (signed URL fetched on click),
// expired / failed rows with "request a new export", `?export=<id>` deep link focusing the row.
import { type ExportJob } from '@truffe-pet-health/shared/api/account';
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { useExportDownload, useExports, useRequestExport } from '../../api/account.ts';
import { ApiClientError } from '../../api/client.ts';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { Alert, Button } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { errorText } from './messages.ts';

export interface ExportSectionProps {
  /** Navigation to the signed URL (default: `window.location.assign`). */
  navigateTo?: (url: string) => void;
  /** Clock, for the expiry check (tests). */
  now?: () => number;
}

const STATUS_KEYS = {
  pending: 'privacy.exportStatusPending',
  ready: 'privacy.exportStatusReady',
  failed: 'privacy.exportStatusFailed',
  cancelled: 'privacy.exportStatusCancelled',
} as const;

function isExpired(job: ExportJob, now: number): boolean {
  return (
    job.status === 'ready' &&
    job.availableUntil !== undefined &&
    Date.parse(job.availableUntil) <= now
  );
}

export function ExportSection({
  navigateTo = (url) => window.location.assign(url),
  now = Date.now,
}: ExportSectionProps): ReactElement {
  const { t } = useTranslation(['account', 'errors', 'common']);
  const format = useUserFormat();
  const exports = useExports();
  const request = useRequestExport();
  const download = useExportDownload();
  const [params] = useSearchParams();
  const target = params.get('export');
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const focused = useRef<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const items = useMemo(() => exports.data?.items ?? [], [exports.data]);
  const pending = items.some((job) => job.status === 'pending');

  useEffect(() => {
    if (!target || focused.current === target) return;
    const row = rowRefs.current.get(target);
    if (row) {
      focused.current = target;
      row.focus();
    }
  }, [target, items]);

  const requestExport = async (): Promise<void> => {
    setMessage(null);
    try {
      await request.mutateAsync();
      setMessage({ tone: 'success', text: t('account:privacy.exportRequested') });
    } catch (error) {
      let text = errorText(t, error);
      if (error instanceof ApiClientError && error.status === 429) {
        const retryAt = error.details?.retryAt;
        text =
          typeof retryAt === 'string' && !Number.isNaN(Date.parse(retryAt))
            ? t('account:privacy.exportLimit', { date: format.formatDateTime(retryAt) })
            : t('errors:exportLimit');
      }
      setMessage({ tone: 'danger', text });
    }
  };
  const offline = useOfflineAwareSubmit(requestExport);

  const downloadExport = async (exportId: string): Promise<void> => {
    setMessage(null);
    try {
      const { url } = await download.mutateAsync(exportId);
      setMessage({ tone: 'success', text: t('account:privacy.exportDownloadStarted') });
      navigateTo(url);
    } catch (error) {
      setMessage({ tone: 'danger', text: errorText(t, error) });
      if (error instanceof ApiClientError && error.code === 'EXPORT_EXPIRED')
        void exports.refetch();
    }
  };

  const requestLabel =
    items.length > 0 ? t('account:privacy.exportRequestNew') : t('account:privacy.exportRequest');

  return (
    <section aria-labelledby="export-title" className="settings-section">
      <h2 id="export-title">{t('account:privacy.exportTitle')}</h2>
      <p>{t('account:privacy.exportIntro')}</p>
      <div role="status" aria-live="polite">
        {message?.tone === 'success' ? <Alert tone="success">{message.text}</Alert> : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
      </div>
      {message?.tone === 'danger' ? <Alert tone="danger">{message.text}</Alert> : null}
      <Button
        onClick={() => void offline.submit()}
        loading={request.isPending}
        loadingLabel={t('account:privacy.exportPending')}
        disabled={pending}
        aria-disabled={offline.disabled || undefined}
      >
        {requestLabel}
      </Button>
      <h3>{t('account:privacy.exportHistory')}</h3>
      {exports.isPending ? (
        <p role="status">{t('account:privacy.exportLoading')}</p>
      ) : exports.isError ? (
        <>
          <Alert tone="danger">{t('account:privacy.exportLoadFailed')}</Alert>
          <Button variant="secondary" onClick={() => void exports.refetch()}>
            {t('account:privacy.exportRetry')}
          </Button>
        </>
      ) : items.length === 0 ? (
        <p>{t('account:privacy.exportEmpty')}</p>
      ) : (
        <ul className="export-list">
          {items.map((job) => {
            const expired = isExpired(job, now());
            const downloadable = job.status === 'ready' && !expired;
            return (
              <li
                key={job.exportId}
                tabIndex={-1}
                ref={(node) => {
                  if (node) rowRefs.current.set(job.exportId, node);
                  else rowRefs.current.delete(job.exportId);
                }}
                aria-label={t('account:privacy.exportRowLabel', {
                  date: format.formatDateTime(job.requestedAt),
                })}
                className="export-list__row"
              >
                <p>
                  {t('account:privacy.exportRequestedOn', {
                    date: format.formatDateTime(job.requestedAt),
                  })}
                  {' · '}
                  <strong>
                    {expired
                      ? t('account:privacy.exportExpired')
                      : t(`account:${STATUS_KEYS[job.status]}`)}
                  </strong>
                </p>
                {downloadable && job.availableUntil ? (
                  <>
                    <p>
                      {t('account:privacy.exportReady', {
                        date: format.formatDateTime(job.availableUntil),
                      })}
                    </p>
                    <Button
                      variant="secondary"
                      loading={download.isPending && download.variables === job.exportId}
                      loadingLabel={t('common:status.loading')}
                      onClick={() => void downloadExport(job.exportId)}
                    >
                      {t('account:privacy.exportDownload')}
                    </Button>
                  </>
                ) : null}
                {job.status === 'failed' ? <p>{t('account:privacy.exportFailed')}</p> : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
