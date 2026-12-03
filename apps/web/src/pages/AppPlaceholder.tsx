import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Owner area placeholder `/app/*` [PLT-03] [PFR-020] (the auth guard arrives in 001). */
export function AppPlaceholder(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t('placeholders.app.title')}</PageHeading>
      <p>{t('placeholders.app.body')}</p>
    </section>
  );
}
