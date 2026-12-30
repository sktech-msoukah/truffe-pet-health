import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';
import { useAuth } from '../auth/AuthProvider.tsx';

/** Public home `/` [US-001] [US-003]: Sign in / Create account (signed out). */
export function Home(): ReactElement {
  const { t } = useTranslation();
  const { t: tr } = useTranslation('rules');
  const { status } = useAuth();
  return (
    <section className="page">
      <PageHeading>{t('placeholders.home.title')}</PageHeading>
      <p>{t('placeholders.home.body')}</p>
      <p>
        <Link to="/rules">{tr('public.title')}</Link>
      </p>
      {status === 'signedOut' ? (
        <p className="page__actions">
          <Link className="ui-button ui-button--primary" to="/sign-up">
            {t('placeholders.home.signUp')}
          </Link>{' '}
          <Link className="ui-button ui-button--secondary" to="/sign-in">
            {t('placeholders.home.signIn')}
          </Link>
        </p>
      ) : null}
    </section>
  );
}
