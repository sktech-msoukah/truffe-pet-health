// Bell slot of the Layout [US-036] [FR-100]: link to the notification centre with the unread count in its
// accessible name, a polite announcement when the count changes, and a refetch on route change (only when the
// 60 s stale time elapsed). No polling: the counter also refetches on window focus (useUnreadCount).
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { notificationKeys, useUnreadCount } from '../api/notifications.ts';

const BADGE_MAX = 99;

export function NotificationBell(): ReactElement {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const query = useUnreadCount();
  const unread = query.data?.unread ?? 0;

  // Route change: refetch the counter if it is stale (staleTime 60 s), never on the first render.
  const firstPath = useRef(pathname);
  useEffect(() => {
    if (firstPath.current === pathname) return;
    firstPath.current = pathname;
    void queryClient.refetchQueries({ queryKey: notificationKeys.unread, stale: true });
  }, [pathname, queryClient]);

  // Polite announcement of a change of the count; the first loaded value is not announced.
  const previous = useRef<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const loaded = query.data !== undefined;
  useEffect(() => {
    if (!loaded) return;
    if (previous.current !== null && previous.current !== unread) {
      setAnnouncement(unread > 0 ? t('bell.labelUnread', { count: unread }) : t('bell.label'));
    }
    previous.current = unread;
  }, [loaded, unread, t]);

  return (
    <>
      <Link to="/app/notifications" className="shell-bell">
        <span>{t('bell.label')}</span>
        {/* The badge slot is always reserved (hidden when 0): the bell never changes width when the
            unread count arrives, so the header does not re-wrap and the page does not shift [NFR-002]. */}{' '}
        <span
          className={
            unread > 0 ? 'shell-bell__badge' : 'shell-bell__badge shell-bell__badge--empty'
          }
          aria-hidden={unread === 0}
        >
          {unread === 0
            ? ''
            : unread > BADGE_MAX
              ? t('bell.badgeOverflow', { max: BADGE_MAX })
              : unread}
        </span>
        {unread > 0 ? (
          <>
            {' '}
            <span className="visually-hidden">{t('bell.unreadWord', { count: unread })}</span>
          </>
        ) : null}
      </Link>
      <span role="status" aria-live="polite" className="visually-hidden">
        {announcement}
      </span>
    </>
  );
}
