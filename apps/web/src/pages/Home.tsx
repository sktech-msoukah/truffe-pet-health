import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Public home page placeholder `/` [PLT-03] [PFR-020]. */
export function Home(): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t('placeholders.home.title')}</PageHeading>
      <p>{t('placeholders.home.body')}</p>
    </section>
  );
}
