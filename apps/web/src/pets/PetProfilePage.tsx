import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Placeholder shell of the route (T014); the screen itself is built by its own task (T023 to T026). */
export function PetProfilePage(): ReactElement {
  const { t } = useTranslation('pets');
  return (
    <section className="page">
      <PageHeading>{t('list.title')}</PageHeading>
    </section>
  );
}
