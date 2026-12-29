// Notification centre [US-036] [FR-100]: newest first, paginated, mark one or all as read.
import { type NotificationView } from '@truffe-pet-health/shared/api/notifications';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import {
  normalizeNotificationType,
  notificationKey,
  useMarkNotificationsRead,
  useNotifications,
  useNotificationText,
} from '../api/notifications.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, Disc5Notice } from '../components/ui/index.ts';

function NotificationItem({
  item,
  text,
  when,
  onMarkRead,
  disabled,
}: {
  item: NotificationView;
  text: string;
  when: string;
  onMarkRead: (id: string) => void;
  disabled: boolean;
}): ReactElement {
  const { t } = useTranslation('notifications');
  const type = normalizeNotificationType(item.type);
  // rules_stale [US-069] [FR-205]: the title carries the count; the body lists the rules and the version.
  const isRulesStale = type === 'rules_stale';
  return (
    <li className={item.read ? 'notif-item' : 'notif-item notif-item--unread'} data-type={type}>
      <p className="notif-item__text">{text}</p>
      {isRulesStale ? (
        <p className="notif-item__body">
          {t('rulesStale.body', {
            count: Number(item.params.count ?? 0),
            rules: String(item.params.rules ?? ''),
            version: String(item.params.version ?? ''),
          })}
        </p>
      ) : null}
      {notificationKey(item.titleKey) === 'dose.due' ? (
        <Disc5Notice label={t('dose.disc5Label')}>{t('dose.disc5')}</Disc5Notice>
      ) : null}
      <p className="notif-item__meta">
        <span className="notif-item__status">
          {item.read ? t('status.read') : t('status.unread')}
        </span>{' '}
        <time dateTime={item.createdAt}>{when}</time>
      </p>
      <div className="notif-item__actions">
        {item.link ? (
          <Link to={item.link}>{isRulesStale ? t('rulesStale.open') : t('open')}</Link>
        ) : null}
        {item.read ? null : (
          <Button
            variant="secondary"
            disabled={disabled}
            onClick={() => onMarkRead(item.notificationId)}
          >
            {t('markRead')}
          </Button>
        )}
      </div>
    </li>
  );
}

export function NotificationCentrePage(): ReactElement {
  const { t } = useTranslation('notifications');
  const format = useUserFormat();
  const textOf = useNotificationText();
  const query = useNotifications();
  const mark = useMarkNotificationsRead();
  const [allDone, setAllDone] = useState(false);

  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const unread = query.data?.pages[0]?.unread ?? 0;

  const markOne = (id: string): void => {
    setAllDone(false);
    mark.mutate({ ids: [id] });
  };
  const markAll = (): void => {
    mark.mutate(
      { all: true },
      {
        onSuccess: () => setAllDone(true),
      },
    );
  };

  let body: ReactElement;
  if (query.isPending) {
    body = <p role="status">{t('loading')}</p>;
  } else if (query.isError) {
    body = (
      <>
        <Alert tone="danger">{t('error')}</Alert>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      </>
    );
  } else if (items.length === 0) {
    body = (
      <div className="notif-empty">
        <h2>{t('empty.title')}</h2>
        <p>{t('empty.body')}</p>
      </div>
    );
  } else {
    body = (
      <>
        <ul className="notif-list">
          {items.map((item) => (
            <NotificationItem
              key={item.notificationId}
              item={item}
              text={textOf(item)}
              when={format.formatDateTime(item.createdAt)}
              onMarkRead={markOne}
              disabled={mark.isPending}
            />
          ))}
        </ul>
        {query.hasNextPage ? (
          <Button
            variant="secondary"
            loading={query.isFetchingNextPage}
            onClick={() => void query.fetchNextPage()}
          >
            {t('loadMore')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <section className="page">
      <PageHeading>{t('title')}</PageHeading>
      <p>{t('intro')}</p>
      {query.isSuccess ? (
        <div className="notif-toolbar">
          <p>{t('unreadCount', { count: unread })}</p>
          {unread > 0 ? (
            <Button variant="secondary" loading={mark.isPending} onClick={markAll}>
              {t('markAllRead')}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div aria-live="polite">
        {allDone && !mark.isError ? <Alert tone="success">{t('allMarked')}</Alert> : null}
        {mark.isError ? <Alert tone="danger">{t('markFailed')}</Alert> : null}
      </div>
      {body}
    </section>
  );
}
