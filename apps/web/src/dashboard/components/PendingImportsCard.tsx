// Pending imports card [US-018] [FR-047] [FR-123] [FR-125] (CL-29): imports waiting for review (at most 5 and the
// total) from `GET /v1/dashboard`. "Review now" opens the review (or the status while it is still saving), "Deleted on"
// tells when an unconfirmed import goes away, "See all" opens the list. No extra request: the data is the dashboard's.
import { type DashboardPendingImport } from '@truffe-pet-health/shared/api/imports';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';

export interface PendingImportsCardProps {
  items: readonly DashboardPendingImport[];
  /** Total of pending imports (may exceed `items`). */
  total?: number | undefined;
}

export function PendingImportsCard({ items, total }: PendingImportsCardProps): ReactElement | null {
  const { t } = useTranslation('dashboard');
  const format = useUserFormat();
  if (items.length === 0) return null;
  const more = Math.max(0, (total ?? items.length) - items.length);
  return (
    <section
      className="dashboard-section dashboard-imports-slot"
      data-section="pending-imports"
      aria-labelledby="dashboard-pending-imports-title"
    >
      <h2 id="dashboard-pending-imports-title" className="dashboard-section__title">
        {t('importsCard.title')}
      </h2>
      <ul className="dashboard-imports">
        {items.map((item) => {
          const saving = item.status === 'confirming';
          const target = item.petName
            ? t('importsCard.forPet', { name: item.petName })
            : t('importsCard.newPet');
          return (
            <li key={item.importId} className="dashboard-imports__item">
              <p>{target}</p>
              <p className="dashboard-imports__meta">
                {t('importsCard.files', { count: item.fileCount })}
                {' · '}
                {t('importsCard.deletesOn', { date: format.formatDate(item.deletesOn) })}
              </p>
              {saving ? (
                <p role="status">{t('importsCard.saving')}</p>
              ) : (
                <p>
                  <Link
                    to={`/app/imports/${encodeURIComponent(item.importId)}/review`}
                    className="ui-button ui-button--primary"
                  >
                    {t('importsCard.reviewNow')}
                  </Link>
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {more > 0 ? <p>{t('importsCard.more', { count: more })}</p> : null}
      <p>
        <Link to="/app/imports">{t('importsCard.seeAll')}</Link>
      </p>
    </section>
  );
}
