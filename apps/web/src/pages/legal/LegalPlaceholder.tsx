import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../../app/PageHeading.tsx';

export type LegalKind = 'terms' | 'privacy';

/** `/legal/terms` and `/legal/privacy` placeholders [FR-001] (feature 002 replaces them). */
export function LegalPlaceholder({ kind }: { kind: LegalKind }): ReactElement {
  const { t } = useTranslation();
  return (
    <section className="page">
      <PageHeading>{t(`placeholders.legal.${kind}.title`)}</PageHeading>
      <p>{t(`placeholders.legal.${kind}.body`)}</p>
    </section>
  );
}
