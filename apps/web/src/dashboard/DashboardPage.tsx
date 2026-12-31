// Signed-in home `/app` [US-018] [US-019] [FR-042..FR-045] [NFR-002] (CL-16, CL-17): needs attention, pet cards and the
// next 30 days from `GET /v1/dashboard`, names and photos from `GET /v1/pets` (both fetched in parallel). The h1 stays
// "My space" (R-11). Every async block reserves its final size.
import { type DashboardResponse } from '@truffe-pet-health/shared/api/dashboard';
import { type PetSummary } from '@truffe-pet-health/shared/api/pets';
import { type ReactElement, Suspense, lazy, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDashboard } from '../api/dashboard.ts';
import { useActivePets } from '../api/pets.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, Skeleton } from '../components/ui/index.ts';
import { AllowanceBanner } from '../features/imports/AllowanceBanner.tsx';
import { ImportEntry } from '../features/imports/ImportEntry.tsx';
import '../styles/dashboard.css';
import { DashboardSection } from './components/DashboardSection.tsx';
import { EmptyState } from './components/EmptyState.tsx';
import { NeedsAttentionList } from './components/NeedsAttentionList.tsx';
import { PetCard } from './components/PetCard.tsx';
import { TripsCard } from './components/TripsCard.tsx';
import { UpcomingWeeks } from './components/UpcomingWeeks.tsx';

// Lazy widget (FR-047): its own chunk; the slot keeps its height while it loads (CLS).
const PendingImportsCard = lazy(async () => ({
  default: (await import('./components/PendingImportsCard.tsx')).PendingImportsCard,
}));

/** Final-size placeholders for needs attention, the cards and the weeks: the page does not move when data arrives. */
function DashboardSkeleton({ label }: { label: string }): ReactElement {
  return (
    <div className="dashboard-skeleton">
      <div className="dashboard__actions" aria-hidden="true" />
      <Skeleton size="list" count={2} label={label} />
      <div className="dashboard-cards" aria-hidden="true">
        <div className="ui-skeleton ui-skeleton--card">
          <div className="ui-skeleton__block" />
        </div>
        <div className="ui-skeleton ui-skeleton--card">
          <div className="ui-skeleton__block" />
        </div>
      </div>
      <div className="ui-skeleton ui-skeleton--list" aria-hidden="true">
        <div className="ui-skeleton__block" />
        <div className="ui-skeleton__block" />
      </div>
    </div>
  );
}

function Content({
  data,
  pets,
  dataUpdatedAt,
  isFetching,
}: {
  data: DashboardResponse;
  pets: readonly PetSummary[];
  dataUpdatedAt: number;
  isFetching: boolean;
}): ReactElement {
  const { t } = useTranslation('dashboard');
  const { t: tImports } = useTranslation('imports');
  const attentionHeading = useRef<HTMLHeadingElement>(null);
  const [announcement, setAnnouncement] = useState('');
  const petsById = useMemo(() => new Map(pets.map((p) => [p.petId, p])), [pets]);
  const petNames = useMemo(() => new Map(pets.map((p) => [p.petId, p.name])), [pets]);
  const live = (
    <p role="status" aria-live="polite" className="visually-hidden">
      {announcement}
    </p>
  );
  if (data.pets.length === 0) {
    return (
      <>
        {live}
        <EmptyState hasArchivedPets={data.hasArchivedPets} />
      </>
    );
  }
  return (
    <>
      {live}
      <AllowanceBanner />
      <div className="dashboard__actions">
        <ImportEntry to="/app/imports/new" className="ui-button ui-button--secondary">
          {tImports('entry.pet')}
        </ImportEntry>
      </div>
      <DashboardSection
        id="needs-attention"
        title={t('sections.needsAttention')}
        items={data.needsAttention}
        hideWhenEmpty
        headingRef={attentionHeading}
      >
        <NeedsAttentionList
          items={data.needsAttention}
          petNames={petNames}
          dataUpdatedAt={dataUpdatedAt}
          isFetching={isFetching}
          headingRef={attentionHeading}
          onAnnounce={setAnnouncement}
        />
      </DashboardSection>
      {data.pendingImports && data.pendingImports.length > 0 ? (
        <Suspense fallback={<PendingImportsPlaceholder items={data.pendingImports} />}>
          <PendingImportsCard items={data.pendingImports} total={data.pendingImportsTotal} />
        </Suspense>
      ) : null}
      <DashboardSection id="pets" title={t('sections.pets')}>
        <div className="dashboard-cards">
          {data.pets.map((summary) => {
            const pet = petsById.get(summary.petId);
            return pet ? <PetCard key={summary.petId} pet={pet} summary={summary} /> : null;
          })}
        </div>
      </DashboardSection>
      <DashboardSection
        id="upcoming"
        title={t('sections.upcoming')}
        items={data.upcoming}
        hideWhenEmpty
      >
        <UpcomingWeeks weeks={data.upcoming} petNames={petNames} />
      </DashboardSection>
      {/* 010 `trips` (FR-046, CL-23): always shown, with "Plan a trip"; absent counts as empty. 007 `imports` stays reserved. */}
      <TripsCard trips={data.trips} total={data.tripsTotal} />
      <DashboardSection
        id="imports"
        title={t('sections.imports')}
        items={data.imports}
        hideWhenEmpty
      />
    </>
  );
}

// Same length as the real line "N fichiers · Supprimé le JJ/MM/AAAA" (never shown: the twin is hidden).
const PLACEHOLDER_META = '0 fichiers · Supprimé le 00/00/0000';

/** Invisible twin of the pending imports card (same classes, same number of rows): reserves its height, so the lazy
 *  chunk arriving does not shift the page (CLS, NFR-002). Hidden from every user and every assistive technology. */
function PendingImportsPlaceholder({
  items,
}: {
  items: readonly { importId: string; status: string }[];
}): ReactElement {
  return (
    <section
      className="dashboard-section dashboard-imports-slot dashboard-imports-slot--placeholder"
      aria-hidden="true"
    >
      <h2 className="dashboard-section__title">&nbsp;</h2>
      <ul className="dashboard-imports">
        {items.map((item) => (
          <li key={item.importId} className="dashboard-imports__item">
            <p>&nbsp;</p>
            <p className="dashboard-imports__meta">{PLACEHOLDER_META}</p>
            <p className={item.status === 'confirming' ? undefined : 'dashboard-imports__button'}>
              &nbsp;
            </p>
          </li>
        ))}
      </ul>
      <p>&nbsp;</p>
    </section>
  );
}

/** Signed-in home `/app` [US-003] [US-018] [US-019]. */
export function DashboardPage(): ReactElement {
  const { t } = useTranslation();
  const { t: tDash } = useTranslation('dashboard');
  const dashboard = useDashboard();
  const petsQuery = useActivePets();
  const failed = dashboard.isError || petsQuery.isError;
  return (
    <section className="page dashboard">
      <PageHeading>{t('placeholders.app.title')}</PageHeading>
      <p className="dashboard__intro">{tDash('intro')}</p>
      {failed ? (
        <Alert tone="danger">
          <p>{tDash('error')}</p>
          <Button
            variant="secondary"
            onClick={() => {
              void dashboard.refetch();
              void petsQuery.refetch();
            }}
          >
            {tDash('retry')}
          </Button>
        </Alert>
      ) : dashboard.data && petsQuery.data ? (
        <Content
          data={dashboard.data}
          pets={petsQuery.data.items}
          dataUpdatedAt={dashboard.dataUpdatedAt}
          isFetching={dashboard.isFetching}
        />
      ) : (
        <DashboardSkeleton label={tDash('loading')} />
      )}
    </section>
  );
}
