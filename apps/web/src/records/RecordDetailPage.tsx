import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';

/** Interim page of T015 (route wiring), replaced by its real implementation in T021/T022. */
export function RecordDetailPage(): ReactElement {
  const { t } = useTranslation('records');
  return (
    <section className="page">
      <PageHeading>{t('title')}</PageHeading>
    </section>
  );
}
