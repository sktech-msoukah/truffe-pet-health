import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { PageHeading } from '../app/PageHeading.tsx';

/** Placeholder: the reminder form is built by T025. */
export function ReminderFormPage(): ReactElement {
  const { t } = useTranslation('reminders');
  const { seriesId } = useParams();
  return (
    <section className="page">
      <PageHeading>{seriesId ? t('form.titleEdit') : t('form.titleNew')}</PageHeading>
    </section>
  );
}
