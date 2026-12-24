import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Placeholder: the notification centre is built by T026. */
export function NotificationCentrePage(): ReactElement {
  const { t } = useTranslation('notifications');
  return (
    <section className="page">
      <PageHeading>{t('title')}</PageHeading>
    </section>
  );
}
