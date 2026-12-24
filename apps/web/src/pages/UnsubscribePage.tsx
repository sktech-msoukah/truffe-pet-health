import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Placeholder: the public unsubscribe page is built by T026. */
export function UnsubscribePage(): ReactElement {
  const { t } = useTranslation('notifications');
  return (
    <section className="page">
      <PageHeading>{t('unsubscribe.title')}</PageHeading>
    </section>
  );
}
