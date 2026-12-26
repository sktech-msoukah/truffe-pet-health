// Pet card [US-018] [FR-042] (CL-16, CL-17): photo, name, species, rabies slot, overdue count and the next 3 items.
import { type DashboardItem, type DashboardPet } from '@truffe-pet-health/shared/api/dashboard';
import { type PetSummary } from '@truffe-pet-health/shared/api/pets';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { PetAvatar, StatusBadge, UserText } from '../../components/ui/index.ts';

export interface PetCardProps {
  pet: PetSummary;
  summary: DashboardPet;
}

function NextItem({ item }: { item: DashboardItem }): ReactElement {
  const { t } = useTranslation('dashboard');
  const format = useUserFormat();
  const date = format.formatDate(item.dueDate);
  if (item.kind === 'course') {
    return (
      <li className="dashboard-card__next-item">
        {t('upcoming.courseNext', { medication: item.title, date, time: item.dueTime ?? '' })}
      </li>
    );
  }
  return (
    <li className="dashboard-card__next-item">
      <UserText>{item.title}</UserText>
      {` · ${date}`}
      {item.dueTime ? ` ${t('item.at', { time: item.dueTime })}` : ''}
    </li>
  );
}

export function PetCard({ pet, summary }: PetCardProps): ReactElement {
  const { t } = useTranslation('dashboard');
  const { t: tPets } = useTranslation('pets');
  const rabiesText =
    summary.rabies.status === 'unknown'
      ? t('pet.rabiesUnknown')
      : `${t('pet.rabiesLabel')}: ${String(summary.rabies.status)}`;
  const headingId = `dashboard-pet-${pet.petId}`;
  return (
    <article className="dashboard-card" aria-labelledby={headingId}>
      <div className="dashboard-card__head">
        <PetAvatar src={pet.thumbUrl ?? null} species={pet.species} alt="" size="sm" />
        <div className="dashboard-card__id">
          <h3 id={headingId} className="dashboard-card__name">
            <UserText>{pet.name}</UserText>
          </h3>
          <p className="dashboard-card__meta">
            {t('pet.species', { species: tPets(`species.${pet.species}`) })}
          </p>
        </div>
      </div>
      <p className="dashboard-card__rabies">{rabiesText}</p>
      <p className="dashboard-card__overdue">
        {summary.overdueCount > 0 ? (
          <StatusBadge status="overdue" label={t('pet.overdue', { count: summary.overdueCount })} />
        ) : (
          t('pet.overdue', { count: 0 })
        )}
      </p>
      <h4 className="dashboard-card__next-title">{t('pet.nextTitle')}</h4>
      {summary.next.length === 0 ? (
        <p className="dashboard-card__empty">{t('pet.nextEmpty')}</p>
      ) : (
        <ul className="dashboard-card__next">
          {summary.next.map((item) => (
            <NextItem key={item.id} item={item} />
          ))}
        </ul>
      )}
      <Link to={`/app/pets/${encodeURIComponent(pet.petId)}`} className="dashboard-card__link">
        {t('pet.link', { name: pet.name })}
      </Link>
    </article>
  );
}
