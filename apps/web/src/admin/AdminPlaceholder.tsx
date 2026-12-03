import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/**
 * Administration placeholder `/admin/*` [PLT-03] [PFR-020]. Loaded lazily (own chunk)
 * through the route `lazy` property; the group guard arrives with the admin slice.
 */
export function AdminPlaceholder(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t('placeholders.admin.title')}</PageHeading>
      <p>{t('placeholders.admin.body')}</p>
    </section>
  );
}
