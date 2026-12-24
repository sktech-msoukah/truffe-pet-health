// Offline explanation of the write actions of 003 [FR-039] (CL-22): shown while offline, next to the disabled actions.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

export function OfflineNote({ offline }: { offline: boolean }): ReactElement | null {
  const { t } = useTranslation('pwa');
  return offline ? (
    <p role="status" className="pets-section__meta">
      {t('offline.submit')}
    </p>
  ) : null;
}
