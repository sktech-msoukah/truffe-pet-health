import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';

/** `/app/imports/new` [OQ-13]: the entry point exists, the import itself ships with feature 007. */
export function ImportComingSoon(): ReactElement {
  const { t } = useTranslation('dashboard');
  return (
    <section className="page">
      <PageHeading>{t('importSoon.title')}</PageHeading>
      <p>{t('importSoon.body')}</p>
      <p>
        <Link to="/app/pets/new">{t('importSoon.back')}</Link>
      </p>
    </section>
  );
}
