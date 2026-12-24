import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Placeholder: the calendar screens are built by T023. */
export function CalendarPage(): ReactElement {
  const { t } = useTranslation('calendar');
  return (
    <section className="page">
      <PageHeading>{t('title')}</PageHeading>
    </section>
  );
}
