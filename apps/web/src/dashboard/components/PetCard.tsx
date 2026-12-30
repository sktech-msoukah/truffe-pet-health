// Pet card [US-018] [FR-042] (CL-16, CL-17): photo, name, species, rabies slot, overdue count and the next 3 items.
import { type DashboardItem, type DashboardPet } from '@truffe-pet-health/shared/api/dashboard';
import { type PetSummary } from '@truffe-pet-health/shared/api/pets';
import { type TFunction } from 'i18next';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { RulesLink } from '../../rules/RulesLink.tsx';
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

type Translate = (key: string, options?: Record<string, unknown>) => string;
type RabiesKind = 'valid' | 'not_yet_valid' | 'expired' | 'invalid' | 'unknown';

/** One distinct silhouette per status: the card never relies on colour alone. */
const RABIES_ICONS: Record<RabiesKind, string> = {
  valid: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12l3 3 5-6',
  not_yet_valid: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2',
  expired: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM6 6l12 12',
  invalid: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9 9l6 6M15 9l-6 6',
  unknown:
    'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.4-1 .9-1 1.7M12 17h.01',
};

/** Card text of the rabies slot (CL-12, FR-042): status, dates in the user format, never a value without its date. */
function rabiesCard(
  slot: DashboardPet['rabies'],
  t: TFunction<'dashboard'>,
  tRules: Translate,
  formatDate: (date: string) => string,
): { kind: RabiesKind; text: string } {
  if (slot.status === 'valid' && slot.validUntil)
    return {
      kind: 'valid',
      text: t('pet.rabies.valid', {
        validUntil: formatDate(slot.validUntil),
        daysLeft: slot.daysLeft ?? 0,
      }),
    };
  if (slot.status === 'not_yet_valid' && slot.validFrom)
    return {
      kind: 'not_yet_valid',
      text: t('pet.rabies.not_yet_valid', { validFrom: formatDate(slot.validFrom) }),
    };
  if (slot.status === 'expired' && slot.endedOn)
    return {
      kind: 'expired',
      text: t('pet.rabies.expired', { endedOn: formatDate(slot.endedOn) }),
    };
  if (slot.status === 'invalid') {
    const code = slot.failedRule ?? '';
    const label = tRules(`ruleLabel.${code}`);
    return {
      kind: 'invalid',
      text: t('pet.rabies.invalid', { rule: label === `ruleLabel.${code}` ? code : label }),
    };
  }
  if (slot.missing?.includes('rules_unavailable'))
    return { kind: 'unknown', text: t('pet.rabies.rulesUnavailable') };
  return { kind: 'unknown', text: t('pet.rabies.unknown') };
}

export function PetCard({ pet, summary }: PetCardProps): ReactElement {
  const { t } = useTranslation('dashboard');
  const { t: tPets } = useTranslation('pets');
  const { t: typedRules } = useTranslation('rules');
  const format = useUserFormat();
  const rabies = rabiesCard(
    summary.rabies,
    t,
    typedRules as unknown as Translate,
    format.formatDate,
  );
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
      <p className="dashboard-card__rabies">
        <svg
          className="dashboard-card__rabies-icon"
          viewBox="0 0 24 24"
          aria-hidden="true"
          focusable="false"
        >
          <path d={RABIES_ICONS[rabies.kind]} />
        </svg>
        <span>{rabies.text}</span>{' '}
        <Link to={`/app/pets/${encodeURIComponent(pet.petId)}#rabies`}>{t('pet.rabies.link')}</Link>{' '}
        <RulesLink />
      </p>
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
