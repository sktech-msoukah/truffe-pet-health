// "Vaccination status" section of the pet profile [US-024] [FR-066] (CL-06, CL-19): one line per disease with a status
// label and icon (never colour alone), the date or the days left, and a link to the record. The rabies slot of 009 is
// not shown here. Reserved height while loading.
import { type HealthStatus } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { useHealthStatus } from '../../api/records.ts';
import {
  Alert,
  Button,
  Skeleton,
  StatusBadge,
  type BadgeStatus,
} from '../../components/ui/index.ts';
import '../../styles/pets.css';

type Valence = HealthStatus['vaccinations'][number];

const BADGE: Record<Valence['status'], BadgeStatus> = {
  up_to_date: 'done',
  expiring: 'due',
  expired: 'overdue',
  no_end_date: 'ended',
};

export function VaccinationStatus({ petId }: { petId: string }): ReactElement {
  const { t } = useTranslation('records');
  const tl = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const format = useUserFormat();
  const health = useHealthStatus(petId);

  const detail = (item: Valence): string | null => {
    switch (item.status) {
      case 'up_to_date':
        return item.validUntil
          ? t('vaccinationStatus.upToDate', { date: format.formatDate(item.validUntil) })
          : null;
      case 'expiring':
        return t('vaccinationStatus.expiring', { days: item.daysLeft ?? 0 });
      case 'expired':
        return item.validUntil
          ? t('vaccinationStatus.expired', { date: format.formatDate(item.validUntil) })
          : null;
      case 'no_end_date':
        return t('vaccinationStatus.noEndDate');
    }
  };

  let body: ReactElement;
  if (health.isPending) {
    body = <Skeleton size="list" label={t('vaccinationStatus.loading')} />;
  } else if (health.isError) {
    body = (
      <>
        <Alert tone="danger">{t('vaccinationStatus.error')}</Alert>
        <Button
          variant="secondary"
          onClick={() => {
            void health.refetch();
          }}
        >
          {t('timeline.retry')}
        </Button>
      </>
    );
  } else if (health.data.vaccinations.length === 0) {
    body = <p>{t('vaccinationStatus.empty')}</p>;
  } else {
    body = (
      <ul className="pets-health__list">
        {health.data.vaccinations.map((item) => {
          const name =
            item.valence === 'other' && item.otherLabel
              ? t('valence.otherNamed', { label: item.otherLabel })
              : tl(`valence.${item.valence}`);
          const text = detail(item);
          return (
            <li key={`${item.valence}-${item.otherLabel ?? ''}`} className="pets-health__item">
              <p className="pets-health__line">
                <strong>{name}</strong>
                <StatusBadge
                  status={BADGE[item.status]}
                  label={tl(`status.vaccination.${item.status}`)}
                />
                {text ? <span>{text}</span> : null}
              </p>
              <Link
                to={`/app/pets/${encodeURIComponent(petId)}/records/${encodeURIComponent(item.recordId)}`}
                aria-label={`${t('vaccinationStatus.openRecord')}: ${name}`}
              >
                {t('vaccinationStatus.openRecord')}
              </Link>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <section aria-labelledby="pet-vaccinations" className="pets-section">
      <h2 id="pet-vaccinations">{t('vaccinationStatus.title')}</h2>
      {body}
    </section>
  );
}
