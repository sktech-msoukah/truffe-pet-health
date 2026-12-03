import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from './PageHeading.tsx';

/** 404 page for any unknown path [PLT-03] [PFR-020]. */
export function NotFound(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t('notFound.title')}</PageHeading>
      <p>{t('notFound.body')}</p>
      <p className="page-actions">
        <Link to="/" className="button">
          {t('notFound.backHome')}
        </Link>
      </p>
    </section>
  );
}
