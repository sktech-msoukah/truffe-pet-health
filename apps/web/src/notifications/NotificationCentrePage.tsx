// Notification centre [US-036] [FR-100]: newest first, paginated, mark one or all as read.
import {
  TripResultChangedParamsSchema,
  type NotificationView,
} from '@truffe-pet-health/shared/api/notifications';
import { OVERALL_STATUSES, type OverallStatus } from '../components/ui/OverallBadge.tsx';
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
import { useTravelWords } from '../travel/useTravelWords.ts';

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
  const { t, i18n } = useTranslation('notifications');
  const type = normalizeNotificationType(item.type);
  // rules_stale [US-069] [FR-205]: the title carries the count; the body lists the rules and the version.
  const isRulesStale = type === 'rules_stale';
  // trip_result_changed [US-054] [FR-164] (CL-16): codes only in the params; words, country name and reason are local.
  const trip =
    type === 'trip_result_changed'
      ? TripResultChangedParamsSchema.safeParse(item.params)
      : undefined;
  const tripParams = trip?.success ? trip.data : undefined;
  // Trip reminders carry the current overall result (CL-22, D11) as a code.
  const readinessCode = item.params.readiness;
  const readiness = OVERALL_STATUSES.includes(readinessCode as OverallStatus)
    ? (readinessCode as string)
    : undefined;
  const words = useTravelWords(tripParams !== undefined || readiness !== undefined);
  let tripBody: string | undefined;
  let heading = text;
  if (tripParams) {
    let destination: string = tripParams.destination;
    try {
      destination =
        new Intl.DisplayNames(i18n.language, { type: 'region' }).of(destination) ?? destination;
    } catch {
      /* keep the code */
    }
    if (words.ready) {
      heading = t('tripResultChanged.title', { destination });
      tripBody = t('tripResultChanged.body', {
        from: words.overall(tripParams.from),
        to: words.overall(tripParams.to),
        reason: words.itemKind(tripParams.reasonItem),
      }).trim();
    } else {
      heading = t('tripResultChanged.title', { destination });
    }
  }
  const link = tripParams ? `/app/trips/${encodeURIComponent(tripParams.tripId)}` : item.link;
  return (
    <li className={item.read ? 'notif-item' : 'notif-item notif-item--unread'} data-type={type}>
      <p className="notif-item__text">{heading}</p>
      {tripBody ? <p className="notif-item__body">{tripBody}</p> : null}
      {readiness && words.ready ? (
        <p className="notif-item__body">
          {t('tripReminder.readiness', { overall: words.overall(readiness) })}
        </p>
      ) : null}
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
        {link ? (
          <Link to={link}>
            {isRulesStale
              ? t('rulesStale.open')
              : tripParams
                ? t('tripResultChanged.open')
                : t('open')}
          </Link>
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
