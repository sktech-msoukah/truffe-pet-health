// Public "Rules and sources" page [US-055] [FR-168] [FR-170] [NFR-002] [NFR-022] (CL-15): no sign-in.
// Lazy route `/rules`. This chunk is deliberately light (heading + intro, no API/schema imports) so the
// largest text paints as soon as it arrives (LCP, SC-007); the data part is a nested lazy chunk that loads
// in parallel behind a skeleton of fixed height (CLS).
import { type ReactElement, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import { PageHeading } from '../app/PageHeading.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import '../styles/rules.css';

const PublicRulesContent = lazy(async () => ({
  default: (await import('./PublicRulesContent.tsx')).PublicRulesContent,
}));

export function PublicRulesPage(): ReactElement {
  const { t } = useTranslation('rules');
  return (
    <section className="page rules-page">
      <PageHeading>{t('public.title')}</PageHeading>
      <p>{t('public.intro')}</p>
      <Suspense fallback={<Skeleton size="list" count={3} label={t('public.loading')} />}>
        <PublicRulesContent />
      </Suspense>
    </section>
  );
}
