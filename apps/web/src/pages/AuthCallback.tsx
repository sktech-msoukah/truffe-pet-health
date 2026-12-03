import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/**
 * Hosted-login redirect target `/auth/callback` [PLT-03] [PFR-020]. Placeholder: the
 * code exchange and the redirect come with the auth screens (001).
 */
export function AuthCallback(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t('placeholders.authCallback.title')}</PageHeading>
      <p role="status">{t('placeholders.authCallback.body')}</p>
    </section>
  );
}
