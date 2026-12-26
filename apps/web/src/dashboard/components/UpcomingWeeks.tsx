// Next 30 days [US-018] [FR-044] (CL-16): items grouped by ISO week (Monday start, owner zone). A course is shown once
// per week with its dose count.
import { type DashboardItem, type DashboardWeek } from '@truffe-pet-health/shared/api/dashboard';
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { CategoryIcon, UserText, WeekHeading } from '../../components/ui/index.ts';

export interface UpcomingWeeksProps {
  weeks: readonly DashboardWeek[];
  petNames: ReadonlyMap<string, string>;
}

function WeekItem({ item, petName }: { item: DashboardItem; petName: string }): ReactElement {
  const { t } = useTranslation('dashboard');
  const { t: tCalendar } = useTranslation('calendar');
  const format = useUserFormat();
  const date = format.formatDate(item.dueDate);
  return (
    <li className="dashboard-week__item">
      <CategoryIcon
        category={item.category}
        label={tCalendar(`category.${item.category}`)}
        labelHidden
      />
      <span className="dashboard-week__text">
        {item.kind === 'course' ? (
          <span>
            {t('upcoming.courseDoses', { medication: item.title, count: item.doseCount ?? 1 })}
          </span>
        ) : (
          <UserText>{item.title}</UserText>
        )}
        <span className="dashboard-week__meta">
          {' · '}
          <UserText>{petName}</UserText>
          {` · ${date}`}
          {item.dueTime ? ` ${t('item.at', { time: item.dueTime })}` : ''}
        </span>
      </span>
    </li>
  );
}

export function UpcomingWeeks({ weeks, petNames }: UpcomingWeeksProps): ReactElement {
  const { t } = useTranslation('dashboard');
  const format = useUserFormat();
  return (
    <div className="dashboard-weeks">
      {weeks.map((week) => (
        <div key={week.weekStart} className="dashboard-week">
          <WeekHeading
            level={3}
            range={t('upcoming.week', { date: format.formatDate(week.weekStart) })}
            startIso={week.weekStart}
          />
          <ul className="dashboard-week__list">
            {week.items.map((item) => (
              <WeekItem key={item.id} item={item} petName={petNames.get(item.petId) ?? ''} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
