import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';

/** Guidance for staff without two-factor authentication [US-007] [FR-014] [NFR-022]. */
export function MfaRequired(): ReactElement {
  const { t } = useTranslation('admin');
  return (
    <section className="page">
      <PageHeading>{t('mfa.title')}</PageHeading>
      <p>{t('mfa.required')}</p>
      <p>{t('mfa.setup')}</p>
      <p className="page-actions">
        <Link to="/app/settings/security" className="button">
          {t('mfa.goToSecurity')}
        </Link>
      </p>
    </section>
  );
}
