// Active condition badges of the pet profile header [US-029] [FR-078] (CL-11, CL-19): allergies first, then
// intolerances, chronic conditions, others, then by name. Resolved items never show here. The texts are displayed as
// entered and never combined with medications or vaccinations (FR-079).
import { type HealthStatus } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat, type UserFormat } from '../../account/useUserFormat.ts';
import { useHealthStatus } from '../../api/records.ts';
import { ConditionBadge } from '../../components/ui/index.ts';
import '../../styles/pets.css';

type Condition = HealthStatus['conditions'][number];

const ORDER: Record<Condition['conditionType'], number> = {
  allergy: 0,
  intolerance: 1,
  chronic: 2,
  other: 3,
};

/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD` shown with its own precision ("since January 2025"). */
export function sinceText(
  since: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  format: UserFormat,
): string {
  if (/^\d{4}$/.test(since)) return t('since.year', { date: since });
  if (/^\d{4}-\d{2}$/.test(since)) {
    const month = new Intl.DateTimeFormat(format.lang, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${since}-01T00:00:00Z`));
    return t('since.month', { date: month });
  }
  return t('since.day', { date: format.formatDate(since) });
}

export function sortConditions(items: readonly Condition[]): Condition[] {
  return [...items].sort(
    (a, b) => ORDER[a.conditionType] - ORDER[b.conditionType] || a.name.localeCompare(b.name),
  );
}

export function ActiveConditions({ petId }: { petId: string }): ReactElement {
  const { t } = useTranslation('records');
  const tl = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const format = useUserFormat();
  const health = useHealthStatus(petId);
  const items = health.data ? sortConditions(health.data.conditions) : [];
  return (
    <div className="pets-health__badges-wrap" role="region" aria-label={t('conditionBadge.region')}>
      {health.isPending ? (
        <p role="status" aria-busy="true" className="pets-health__badges">
          <span className="visually-hidden">{t('course.loading')}</span>
        </p>
      ) : items.length > 0 ? (
        <ul className="pets-health__badges">
          {items.map((item) => (
            <li key={item.recordId}>
              <ConditionBadge prefix={tl(`conditionBadge.prefix.${item.conditionType}`)}>
                {item.name}
              </ConditionBadge>
              {item.since ? (
                <span className="pets-health__since"> {sinceText(item.since, tl, format)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
