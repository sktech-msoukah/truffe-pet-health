// Offline banner [FR-039] (T017): persistent notice while offline, brief "back online" notice.
import { useEffect, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Banner } from '../components/ui/index.ts';
import { useNetworkStatus } from './network-status.ts';

const BACK_ONLINE_MS = 4000;

export function OfflineBanner(): ReactElement | null {
  const { t } = useTranslation('pwa');
  const { online } = useNetworkStatus();
  const [backOnline, setBackOnline] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onOffline = (): void => {
      clearTimeout(timer);
      setBackOnline(false);
    };
    const onOnline = (): void => {
      setBackOnline(true);
      clearTimeout(timer);
      timer = setTimeout(() => {
        setBackOnline(false);
      }, BACK_ONLINE_MS);
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!online) {
    return (
      <Banner tone="warning" label={t('offline.banner')}>
        {t('offline.banner')} {t('offline.inputKept')}
      </Banner>
    );
  }
  if (backOnline) {
    return (
      <Banner tone="success" label={t('offline.backOnline')}>
        {t('offline.backOnline')}
      </Banner>
    );
  }
  return null;
}
