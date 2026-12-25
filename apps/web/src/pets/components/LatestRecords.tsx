// "Health record" section of the pet profile [US-030] [FR-080] (CL-19): the latest 5 timeline items, "See all" and
// "Add a record" (hidden for an archived pet). Reserved height while loading.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useTimeline } from '../../api/records.ts';
import { Alert, Button, Skeleton } from '../../components/ui/index.ts';
import { TimelineRow } from '../../records/components/TimelineRow.tsx';
import '../../styles/pets.css';

const LATEST = 5;

export function LatestRecords({
  petId,
  readOnly,
}: {
  petId: string;
  readOnly: boolean;
}): ReactElement {
  const { t } = useTranslation('records');
  const timeline = useTimeline(petId, { limit: LATEST });
  const base = `/app/pets/${encodeURIComponent(petId)}/records`;
  const items = timeline.data?.pages[0]?.items.slice(0, LATEST) ?? [];

  let body: ReactElement;
  if (timeline.isPending) {
    body = <Skeleton size="list" label={t('timeline.loading')} />;
  } else if (timeline.isError) {
    body = (
      <>
        <Alert tone="danger">{t('timeline.error')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void timeline.refetch();
          }}
        >
          {t('timeline.retry')}
        </Button>
      </>
    );
  } else if (items.length === 0) {
    body = <p>{t('profile.latestEmpty')}</p>;
  } else {
    body = (
      <ul className="records-list">
        {items.map((item) => (
          <TimelineRow key={item.recordId} item={item} petId={petId} />
        ))}
      </ul>
    );
  }
  return (
    <section aria-labelledby="pet-health-record" className="pets-section">
      <h2 id="pet-health-record">{t('profile.healthRecord')}</h2>
      {body}
      <div className="pets-health__actions">
        <Link to={base}>{t('timeline.seeAll')}</Link>
        {readOnly ? null : <Link to={`${base}/new`}>{t('timeline.add')}</Link>}
      </div>
    </section>
  );
}
