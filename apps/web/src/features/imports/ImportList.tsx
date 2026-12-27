// Imports list [US-046] [FR-126] [FR-134] [FR-137] [NFR-022] (CL-04, CL-25): status, file count, "Not saved, to review",
// deletion date and the actions of each import, with loading, empty, error and success states. The DISC-1 text is the
// footer of the app layout.
import { useMemo, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { PageHeading } from '../../app/PageHeading.tsx';
import { Alert, Button, Skeleton } from '../../components/ui/index.ts';
import '../../styles/imports.css';
import { useImports } from './hooks.ts';

export function ImportList(): ReactElement {
  const { t } = useTranslation('imports');
  const format = useUserFormat();
  const location = useLocation();
  const discarded = (location.state as { discarded?: boolean } | null)?.discarded === true;
  const list = useImports();
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);

  const start = (
    <Link className="ui-button ui-button--primary" to="/app/imports/new">
      {t('list.start')}
    </Link>
  );

  let content: ReactElement;
  if (list.isPending) {
    content = <Skeleton size="list" count={3} label={t('loading')} />;
  } else if (list.isError) {
    content = (
      <Alert tone="danger" title={t('error')}>
        <Button
          variant="secondary"
          onClick={() => {
            void list.refetch();
          }}
        >
          {t('retryLoad')}
        </Button>
      </Alert>
    );
  } else if (items.length === 0) {
    content = (
      <section className="imports-empty" aria-labelledby="imports-empty-title">
        <h2 id="imports-empty-title">{t('list.empty.title')}</h2>
        <p>{t('list.empty.body')}</p>
        {start}
      </section>
    );
  } else {
    content = (
      <>
        <ul className="imports-list" aria-label={t('list.listLabel')}>
          {items.map((item) => {
            const reviewable =
              item.status === 'ready_for_review' || item.status === 'partially_completed';
            return (
              <li key={item.importId} className="imports-card">
                <p className="imports-card__title">
                  <span className="imports-status" data-status={item.status}>
                    {t(`status.${item.status}`)}
                  </span>{' '}
                  <span>{t('list.files', { count: item.fileCount })}</span>
                </p>
                <p className="imports-card__meta">
                  {item.petName ? (
                    <span>{t('list.target', { name: item.petName })}</span>
                  ) : (
                    <span>{t('list.targetNewPet')}</span>
                  )}
                </p>
                {item.notSaved === true ? (
                  <p className="imports-card__flag">{t('notSaved')}</p>
                ) : null}
                {item.deletesOn ? (
                  <p className="imports-card__meta" title={t('list.deletesOnHint')}>
                    {t('list.deletesOn', { date: format.formatDate(item.deletesOn) })}
                  </p>
                ) : null}
                {item.reason ? (
                  <p className="imports-card__meta">{t(`reason.${item.reason}`)}</p>
                ) : null}
                <p className="imports-card__actions">
                  {reviewable ? (
                    <Link
                      className="ui-button ui-button--primary"
                      to={`/app/imports/${item.importId}/review`}
                    >
                      {t('list.review')}
                    </Link>
                  ) : null}
                  <Link
                    className="ui-button ui-button--secondary"
                    to={`/app/imports/${item.importId}`}
                  >
                    {t('list.open')}
                  </Link>
                </p>
              </li>
            );
          })}
        </ul>
        {list.hasNextPage ? (
          <Button
            variant="secondary"
            loading={list.isFetchingNextPage}
            loadingLabel={t('loading')}
            onClick={() => {
              void list.fetchNextPage();
            }}
          >
            {t('list.loadMore')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <section className="page imports-page" aria-busy={list.isPending || undefined}>
      <PageHeading>{t('list.title')}</PageHeading>
      <p>{t('intro')}</p>
      <div role="status" aria-live="polite">
        {discarded ? <Alert tone="success">{t('discard.done')}</Alert> : null}
      </div>
      {items.length > 0 ? <p className="imports-page__add">{start}</p> : null}
      {content}
    </section>
  );
}
