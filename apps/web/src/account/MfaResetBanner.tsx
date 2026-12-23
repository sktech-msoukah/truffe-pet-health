import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useSession } from '../api/queries.ts';
import { Banner } from '../components/ui/index.ts';

/** Shown after a support MFA reset until the user sets TOTP up again [US-007] [FR-192] [NFR-022]. */
export function MfaResetBanner(): ReactElement | null {
  const { t } = useTranslation('account');
  const session = useSession();
  if (!session.data?.mfaResetPending) return null;
  return (
    <Banner tone="warning" label={t('banners.mfaResetLabel')}>
      {t('banners.mfaReset')} <Link to="/app/settings/security">{t('banners.mfaResetLink')}</Link>
    </Banner>
  );
}
