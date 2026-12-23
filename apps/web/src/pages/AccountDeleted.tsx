// Public confirmation after an account deletion request [US-011] [FR-023] [FR-025] [NFR-022]:
// the confirmation email notice, and the way back (re-sign-up with the same address is allowed).
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';

export function AccountDeleted(): ReactElement {
  const { t } = useTranslation('account');
  return (
    <section className="page" aria-live="polite">
      <PageHeading>{t('deletion.deletedTitle')}</PageHeading>
      <p>{t('deletion.deletedBody')}</p>
      <p>{t('deletion.deletedEmail')}</p>
      <p>{t('deletion.deletedResignup')}</p>
      <p>
        <Link to="/sign-up">{t('deletion.deletedSignUp')}</Link>
        {' · '}
        <Link to="/">{t('deletion.deletedHome')}</Link>
      </p>
    </section>
  );
}
