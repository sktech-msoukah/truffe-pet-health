// Shell banner "your export is ready" [US-010] [FR-021] [NFR-022]: from `session.exportReady`, links to
// the export section of Privacy settings (the `?export=<id>` deep link focuses the row).
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthProvider.tsx';
import { Banner } from '../components/ui/index.ts';
import { PRIVACY_SETTINGS_PATH } from './paths.ts';

export { PRIVACY_SETTINGS_PATH };

export function ExportReadyBanner(): ReactElement | null {
  const { t } = useTranslation('account');
  const { status, account } = useAuth();
  const ready = account?.exportReady;
  if (status !== 'signedIn' || !ready) return null;
  return (
    <Banner tone="success" label={t('banners.exportReadyLabel')}>
      {t('banners.exportReady')}{' '}
      <Link to={`${PRIVACY_SETTINGS_PATH}?export=${encodeURIComponent(ready.exportId)}`}>
        {t('banners.exportReadyLink')}
      </Link>
    </Banner>
  );
}
