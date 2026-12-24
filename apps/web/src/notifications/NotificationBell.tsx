// Bell slot of the Layout [US-036] [FR-100]: link to the notification centre with the unread count in its
// accessible name. Minimal version of T013; T026 adds the polite announcement and the refetch on route change.
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUnreadCount } from '../api/notifications.ts';

const BADGE_MAX = 99;

export function NotificationBell(): ReactElement {
  const { t } = useTranslation();
  const unread = useUnreadCount().data?.unread ?? 0;
  const label = unread > 0 ? t('bell.labelUnread', { count: unread }) : t('bell.label');
  return (
    <Link to="/app/notifications" className="shell-bell" aria-label={label}>
      <span aria-hidden="true">{t('bell.label')}</span>
      {unread > 0 ? (
        <span className="shell-bell__badge" aria-hidden="true">
          {unread > BADGE_MAX ? t('bell.badgeOverflow', { max: BADGE_MAX }) : unread}
        </span>
      ) : null}
    </Link>
  );
}
