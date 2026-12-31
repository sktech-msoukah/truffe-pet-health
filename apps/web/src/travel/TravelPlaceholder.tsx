// Placeholder trip pages of 010 [FR-158] (T010): replaced by T023 to T025. Only the heading and an intro line.
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

export type TravelPlaceholderKey = 'list' | 'wizard' | 'check' | 'detail';

const TITLES: Record<TravelPlaceholderKey, string> = {
  list: 'travel:list.title',
  wizard: 'travel:wizard.title',
  check: 'travel:wizard.title',
  detail: 'travel:title',
};

export function TravelPlaceholder({ page }: { page: TravelPlaceholderKey }): ReactElement {
  // The `travel` namespace is registered at runtime (lazy), so it is outside the typed catalogue.
  const t = useTranslation().t as unknown as (key: string) => string;
  return (
    <section>
      <h1>{t(TITLES[page])}</h1>
      <p>{t('travel:intro')}</p>
    </section>
  );
}
