import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from './PageHeading.tsx';

/**
 * Error boundary of the pages [PLT-03] [PFR-020]: a failed page (for example the lazy
 * admin chunk not loading) keeps the shell and shows a reload action, never a blank page.
 */
export function RouteError(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page" role="alert">
      <PageHeading>{t('routeError.title')}</PageHeading>
      <p>{t('routeError.body')}</p>
      <p className="page-actions">
        <button
          type="button"
          className="button"
          onClick={() => {
            window.location.reload();
          }}
        >
          {t('routeError.reload')}
        </button>
        <Link to="/" className="button button--secondary">
          {t('notFound.backHome')}
        </Link>
      </p>
    </section>
  );
}
