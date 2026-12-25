import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';

/** Signed-in home `/app` [US-003]. Interim page of T015, replaced by the real dashboard of T020. */
export function DashboardPage(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t('placeholders.app.title')}</PageHeading>
      <p>{t('placeholders.app.body')}</p>
      <p>
        <Link to="/app/pets">{t('nav.pets')}</Link>
      </p>
      <p>
        <Link to="/app/settings/security">{t('placeholders.app.securityLink')}</Link>
      </p>
    </section>
  );
}
