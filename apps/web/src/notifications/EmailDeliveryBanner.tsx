// Banner slot [US-039] [FR-105]: shown while the session flags an email delivery issue; links to the email
// change in the security settings. Minimal version of T013; T026 completes it.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider.tsx';
import { Banner } from '../components/ui/index.ts';

export function EmailDeliveryBanner(): ReactElement | null {
  const { t } = useTranslation();
  const { status, account } = useAuth();
  if (status !== 'signedIn' || account?.emailDeliveryIssue !== true) return null;
  return (
    <Banner tone="warning" label={t('emailBanner.title')}>
      {t('emailBanner.body')} <Link to="/app/settings/security">{t('emailBanner.action')}</Link>
    </Banner>
  );
}
