// One timeline row [US-030] [FR-080] (shared by the timeline page and the pet profile "Health record" section).
import { type HealthRecordCategory } from '@truffe-pet-health/shared/model/keys';
import { type TimelineItem } from '@truffe-pet-health/shared/api/records';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import {
  CategoryIcon,
  StatusBadge,
  UserText,
  type BadgeStatus,
  type ReminderCategory,
} from '../../components/ui/index.ts';
import '../../styles/records.css';

/** The design-system glyph of each record category (visits use the calendar, conditions the generic tag). */
const ICON_OF: Record<HealthRecordCategory, ReminderCategory> = {
  vaccination: 'vaccination',
  antiparasitic: 'antiparasitic',
  medication: 'medication',
  visit: 'appointment',
  condition: 'other',
};

/** Maps the status string of an item to a badge; unknown values show no badge. */
function badgeOf(
  category: TimelineItem['category'],
  status: string | undefined,
): { badge: BadgeStatus; key: string } | null {
  if (!status) return null;
  const map: Record<string, Record<string, BadgeStatus>> = {
    visit: { completed: 'done', planned: 'upcoming', cancelled: 'skipped' },
    medication: { active: 'active', ended: 'ended', stopped: 'skipped' },
    condition: { active: 'active', resolved: 'ended' },
    vaccination: { up_to_date: 'done', expiring: 'due', expired: 'overdue', no_end_date: 'ended' },
  };
  const badge = map[category]?.[status];
  if (!badge) return null;
  const ns = category === 'medication' ? 'course' : category;
  return { badge, key: `status.${ns}.${status}` };
}

export function TimelineRow({ item, petId }: { item: TimelineItem; petId: string }): ReactElement {
  const { t } = useTranslation('records');
  const format = useUserFormat();
  const status = badgeOf(item.category, item.status);
  const href = `/app/pets/${encodeURIComponent(petId)}/records/${encodeURIComponent(item.recordId)}`;
  return (
    <li className="records-row">
      <div className="records-row__body">
        <p className="records-row__meta">
          <CategoryIcon
            category={ICON_OF[item.category]}
            label={t(`category.${item.category}`)}
            className="records-row__icon"
          />
          <span aria-hidden="true"> · </span>
          <time dateTime={item.date}>{format.formatDate(item.date)}</time>
          {item.time ? <span> {t('timeline.time', { time: item.time })}</span> : null}
        </p>
        <Link to={href} className="records-row__title">
          <UserText>{item.title}</UserText>
        </Link>
        {item.subtitle ? (
          <UserText as="p" className="records-row__subtitle">
            {item.subtitle}
          </UserText>
        ) : null}
        <div className="records-row__badges">
          {status ? (
            <StatusBadge
              status={status.badge}
              label={(t as unknown as (k: string) => string)(status.key)}
            />
          ) : null}
          {item.origin === 'ai-import' ? (
            <span className="records-row__tag">{t('origin.badgeAi')}</span>
          ) : null}
          {item.hasReminder ? (
            <span className="records-row__tag">{t('timeline.reminderLinked')}</span>
          ) : null}
        </div>
      </div>
    </li>
  );
}
