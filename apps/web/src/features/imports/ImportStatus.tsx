// Import status [US-044] [US-046] [FR-126] [FR-133] [FR-145] [NFR-022] (CL-04, CL-07, CL-25, CL-26): import and file statuses
// with their reasons, the polling stop message, and the actions "Review", "Retry", "Enter manually" (005 record form)
// and "Discard" (CL-25 confirmation dialog). The DISC-1 text is the footer of the app layout.
import { type ImportView } from '@truffe-pet-health/shared/api/imports';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { ApiClientError } from '../../api/client.ts';
import { PageHeading } from '../../app/PageHeading.tsx';
import { Alert, Button, Dialog, Skeleton } from '../../components/ui/index.ts';
import '../../styles/imports.css';
import { useAllowanceGate } from './useAllowanceGate.ts';
import { useApplyAllowanceError } from './allowance.ts';
import { useIdempotencyKey } from './api.ts';
import { readOnlyReasonOf } from './reviewHelpers.ts';
import { useDiscardImport, useImportPolling, useRetryImport } from './hooks.ts';

type Action = NonNullable<ImportView['actions']>[number];

/** Actions of the view; derived from the status when the server did not send them. */
function actionsOf(view: ImportView): readonly Action[] {
  if (view.actions) return view.actions;
  switch (view.status) {
    case 'ready_for_review':
      return ['review', 'discard'];
    case 'partially_completed':
      return ['review', 'retry', 'discard'];
    case 'failed':
      return ['retry', 'enter_manually', 'discard'];
    case 'confirmed':
      return ['reminders'];
    case 'confirming':
      return [];
    default:
      return ['discard'];
  }
}

export function ImportStatus(): ReactElement {
  const { t } = useTranslation('imports');
  const format = useUserFormat();
  const navigate = useNavigate();
  const { importId } = useParams();
  const { query, timedOut } = useImportPolling(importId);
  const retry = useRetryImport();
  const discard = useDiscardImport();
  const key = useIdempotencyKey();
  const applyAllowanceError = useApplyAllowanceError();
  const gate = useAllowanceGate();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [message, setMessage] = useState<{ tone: 'danger'; text: string } | null>(null);

  const view = query.data;
  if (query.isPending) {
    return (
      <section className="page imports-page" aria-busy="true">
        <PageHeading>{t('detail.title')}</PageHeading>
        <Skeleton size="card" label={t('loading')} />
      </section>
    );
  }
  if (query.isError || !view) {
    const missing = query.error instanceof ApiClientError && query.error.status === 404;
    return (
      <section className="page imports-page">
        <PageHeading>{t('detail.title')}</PageHeading>
        <Alert tone="danger">{missing ? t('detail.notFound') : t('error')}</Alert>
        <p className="imports-page__add">
          {missing ? null : (
            <Button
              variant="secondary"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('retryLoad')}
            </Button>
          )}{' '}
          <Link className="ui-button ui-button--secondary" to="/app/imports">
            {t('actions.backToList')}
          </Link>
        </p>
      </section>
    );
  }

  const actions = actionsOf(view);
  const done = view.files.filter((f) => f.status === 'done').length;
  const inProgress =
    view.status === 'draft' || view.status === 'queued' || view.status === 'processing';
  const manualHref =
    view.target.kind === 'pet' ? `/app/pets/${view.target.petId}/records/new` : '/app/pets/new';

  const runRetry = (): void => {
    setMessage(null);
    retry.mutate(
      { importId: view.importId, idempotencyKey: key.current() },
      {
        onSuccess: () => {
          key.renew();
        },
        onError: (error) => {
          const reason = readOnlyReasonOf(error);
          if (reason) {
            setMessage({ tone: 'danger', text: t(`readOnly.${reason}`) });
            void query.refetch();
            return;
          }
          // 008 CL-06: a 409 on the monthly quota or the spend cap shows the allowance texts (cache updated).
          if (applyAllowanceError(error)) {
            setMessage(null);
            return;
          }
          const limit = error instanceof ApiClientError ? error.details?.limit : undefined;
          const max = error instanceof ApiClientError ? error.details?.max : undefined;
          setMessage({
            tone: 'danger',
            text:
              limit === 'monthly_imports' && typeof max === 'number'
                ? t('limits.monthly', { max })
                : t('detail.retryFailed'),
          });
        },
      },
    );
  };
  const runDiscard = (): void => {
    discard.mutate(
      { importId: view.importId, version: view.version },
      {
        onSuccess: () => {
          setConfirmOpen(false);
          void navigate('/app/imports', { state: { discarded: true } });
        },
        onError: (error) => {
          if (readOnlyReasonOf(error)) void query.refetch();
        },
      },
    );
  };

  // CL-02: only a retry from `failed` reserves quota, so the monthly limit blocks it only then; the pause blocks always.
  const retryBlocked =
    gate.block === 'ai_spend_cap' || (gate.block === 'monthly_imports' && view.status === 'failed');
  const retryReason = retryBlocked ? gate.reason : null;

  return (
    <section className="page imports-page" aria-busy={inProgress || undefined}>
      <PageHeading>{t('detail.title')}</PageHeading>

      <p className="imports-status-line" role="status" aria-live="polite">
        <span className="visually-hidden">{t('detail.statusLabel')}: </span>
        <span className="imports-status" data-status={view.status}>
          {t(`status.${view.status}`)}
        </span>
        {view.fileCount > 0 && inProgress ? (
          <span> {t('detail.progress', { done, total: view.files.length || view.fileCount })}</span>
        ) : null}
      </p>

      {view.reason ? <Alert tone="danger">{t(`reason.${view.reason}`)}</Alert> : null}
      {view.status === 'failed' ? <Alert tone="info">{t('detail.failedNote')}</Alert> : null}
      {view.status === 'partially_completed' ? (
        <Alert tone="warning">{t('detail.partialNote')}</Alert>
      ) : null}
      {view.status === 'confirmed' ? (
        <Alert tone="success">{t('detail.confirmedNote')}</Alert>
      ) : null}
      {view.status === 'confirming' ? <p>{t('status.confirming')}</p> : null}
      {inProgress ? <p>{t('detail.leave')}</p> : null}
      {retryReason && actions.includes('retry') ? (
        <Alert tone="warning" id="imports-retry-reason">
          {retryReason}
        </Alert>
      ) : null}
      {timedOut ? <Alert tone="info">{t('detail.stillRunning')}</Alert> : null}
      {view.status === 'ready_for_review' || view.status === 'partially_completed' ? (
        <p className="imports-card__flag">{t('notSaved')}</p>
      ) : null}
      {view.deletesOn ? (
        <p className="imports-card__meta" title={t('list.deletesOnHint')}>
          {t('list.deletesOn', { date: format.formatDate(view.deletesOn) })}
        </p>
      ) : null}

      <h2>{t('detail.filesTitle')}</h2>
      <ul className="imports-files" aria-label={t('detail.filesLabel')}>
        {view.files.map((file, i) => (
          <li key={file.fileId} className="imports-file" data-status={file.status}>
            <span className="imports-file__name">{t('detail.file', { n: i + 1 })}</span>
            <span className="imports-status" data-status={file.status}>
              {t(`fileStatus.${file.status}`)}
            </span>
            {file.reason ? (
              <span className="imports-file__reason">{t(`reason.${file.reason}`)}</span>
            ) : null}
            {file.pages !== undefined ? (
              <span className="imports-file__meta">{t('wizard.pages', { count: file.pages })}</span>
            ) : null}
          </li>
        ))}
      </ul>

      <div role="status" aria-live="polite">
        {message ? <Alert tone={message.tone}>{message.text}</Alert> : null}
      </div>

      <div className="imports-card__actions" role="group" aria-label={t('detail.actionsLabel')}>
        {actions.includes('review') ? (
          <Link
            className="ui-button ui-button--primary"
            to={`/app/imports/${view.importId}/review`}
          >
            {t('detail.review')}
          </Link>
        ) : null}
        {actions.includes('reminders') ? (
          <Link
            className="ui-button ui-button--primary"
            to={`/app/imports/${view.importId}/reminders`}
          >
            {t('detail.reminders')}
          </Link>
        ) : null}
        {actions.includes('retry') ? (
          <Button
            loading={retry.isPending}
            loadingLabel={t('saving')}
            aria-disabled={retryBlocked || undefined}
            aria-describedby={retryReason ? 'imports-retry-reason' : undefined}
            onClick={() => {
              if (!retryBlocked) runRetry();
            }}
          >
            {t('detail.retry')}
          </Button>
        ) : null}
        {actions.includes('enter_manually') ? (
          <Link className="ui-button ui-button--secondary" to={manualHref}>
            {t('detail.enterManually')}
          </Link>
        ) : null}
        {actions.includes('discard') ? (
          <Button
            variant="danger"
            onClick={() => {
              discard.reset();
              setConfirmOpen(true);
            }}
          >
            {t('discard.button')}
          </Button>
        ) : null}
        <Link className="ui-button ui-button--ghost" to="/app/imports">
          {t('actions.backToList')}
        </Link>
      </div>

      <Dialog
        open={confirmOpen}
        onClose={() => {
          setConfirmOpen(false);
        }}
        busy={discard.isPending}
        title={t('discard.title')}
        description={t('discard.body')}
        actions={
          <>
            <Button
              variant="secondary"
              disabled={discard.isPending}
              onClick={() => {
                setConfirmOpen(false);
              }}
            >
              {t('discard.cancel')}
            </Button>
            <Button
              variant="danger"
              loading={discard.isPending}
              loadingLabel={t('saving')}
              onClick={runDiscard}
            >
              {t('discard.confirm')}
            </Button>
          </>
        }
      >
        <div role="status" aria-live="polite">
          {discard.isError ? (
            <Alert tone="danger">
              {(() => {
                const reason = readOnlyReasonOf(discard.error);
                return reason ? t(`readOnly.${reason}`) : t('discard.failed');
              })()}
            </Alert>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}
