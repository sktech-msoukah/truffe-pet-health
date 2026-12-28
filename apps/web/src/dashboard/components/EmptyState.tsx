// Empty state [US-019] [FR-045] (CL-17): no active pet. Two actions, a link to the archived pets when there are some.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AllowanceBanner } from '../../features/imports/AllowanceBanner.tsx';
import { ImportEntry } from '../../features/imports/ImportEntry.tsx';

export interface EmptyStateProps {
  hasArchivedPets: boolean;
}

export function EmptyState({ hasArchivedPets }: EmptyStateProps): ReactElement {
  const { t } = useTranslation('dashboard');
  return (
    <section className="dashboard-empty" aria-labelledby="dashboard-empty-title">
      <h2 id="dashboard-empty-title">{t('empty.title')}</h2>
      <p>{t('empty.body')}</p>
      <AllowanceBanner />
      <div className="dashboard-empty__actions">
        <Link to="/app/pets/new" className="ui-button ui-button--primary">
          {t('empty.addPet')}
        </Link>
        <ImportEntry to="/app/imports/new" className="ui-button ui-button--secondary">
          {t('empty.import')}
        </ImportEntry>
      </div>
      {hasArchivedPets ? (
        <p>
          <Link to="/app/pets?view=archived">{t('empty.seeArchived')}</Link>
        </p>
      ) : null}
    </section>
  );
}
