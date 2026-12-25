// Needs attention [US-018] [FR-043] (CL-16, CL-17): overdue and due-today items across the active pets, each with its
// quick actions. After an action the focus moves to the next item (or the section heading) and the result is announced.
import { type DashboardItem } from '@truffe-pet-health/shared/api/dashboard';
import { type ReactElement, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { useUserFormat } from '../../account/useUserFormat.ts';
import {
  Alert,
  Button,
  CategoryIcon,
  Disc5Notice,
  StatusBadge,
  UserText,
} from '../../components/ui/index.ts';
import { type ActionOutcome, QuickActions } from './QuickActions.tsx';

export interface NeedsAttentionListProps {
  items: readonly DashboardItem[];
  /** Pet names by id (from `GET /v1/pets`). */
  petNames: ReadonlyMap<string, string>;
  /** Timestamp of the last dashboard fetch: the focus moves once the refetch after an action has landed. */
  dataUpdatedAt: number;
  isFetching: boolean;
  /** Heading of the section: the focus fallback when no item is left. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Polite announcement for the page-level live region. */
  onAnnounce: (message: string) => void;
}

interface FocusRequest {
  /** Item ids to try, in order. */
  candidates: string[];
  since: number;
}

const STATE_BADGE = {
  overdue: 'overdue',
  due_today: 'due',
  due_soon: 'upcoming',
  scheduled: 'upcoming',
} as const;

function ItemRow({
  item,
  petName,
  onSuccess,
  onFailure,
  register,
}: {
  item: DashboardItem;
  petName: string;
  onSuccess: (item: DashboardItem, outcome: ActionOutcome) => void;
  onFailure: (message: string) => void;
  register: (id: string, element: HTMLLIElement | null) => void;
}): ReactElement {
  const { t } = useTranslation('dashboard');
  const { t: tCalendar } = useTranslation('calendar');
  const { t: tReminders } = useTranslation('reminders');
  const { t: tRecords } = useTranslation('records');
  const format = useUserFormat();
  const date = format.formatDate(item.dueDate);
  const isAppointmentQuestion = item.actions.includes('complete_appointment');
  const when =
    item.state === 'overdue'
      ? t('needsAttention.overdueSince', { date })
      : item.dueTime
        ? t('needsAttention.dueTodayAt', { time: item.dueTime })
        : t('needsAttention.dueToday');
  return (
    <li
      ref={(element) => {
        register(item.id, element);
      }}
      tabIndex={-1}
      className="dashboard-item"
      data-kind={item.kind}
    >
      <div className="dashboard-item__main">
        <p className="dashboard-item__title">
          <CategoryIcon
            category={item.category}
            label={tCalendar(`category.${item.category}`)}
            labelHidden
          />
          <UserText className="dashboard-item__name">{item.title}</UserText>
        </p>
        <p className="dashboard-item__meta">
          <UserText>{petName}</UserText>
          {` · ${t(`item.kind.${item.kind}`)} · ${when}`}
        </p>
        <p className="dashboard-item__status">
          <StatusBadge status={STATE_BADGE[item.state]} label={tReminders(`state.${item.state}`)} />
          {item.snoozedUntil ? (
            <span className="dashboard-item__snoozed">
              {t('needsAttention.snoozedUntil', { date: format.formatDate(item.snoozedUntil) })}
            </span>
          ) : null}
        </p>
        {isAppointmentQuestion ? (
          <p className="dashboard-item__question">{t('appointment.question')}</p>
        ) : null}
        {item.dosageText ? (
          <>
            <p className="dashboard-item__dose">
              <UserText>{item.dosageText}</UserText>
            </p>
            <Disc5Notice label={tCalendar('detail.dosage')}>{tRecords('disc5')}</Disc5Notice>
          </>
        ) : null}
      </div>
      <QuickActions item={item} onSuccess={onSuccess} onFailure={onFailure} />
    </li>
  );
}

export function NeedsAttentionList({
  items,
  petNames,
  dataUpdatedAt,
  isFetching,
  headingRef,
  onAnnounce,
}: NeedsAttentionListProps): ReactElement {
  const { t } = useTranslation('dashboard');
  const { t: tReminders } = useTranslation('reminders');
  const navigate = useNavigate();
  const format = useUserFormat();
  const rows = useRef(new Map<string, HTMLLIElement>());
  const [failure, setFailure] = useState<string | null>(null);
  const [offer, setOffer] = useState<NonNullable<ActionOutcome['offer']> | null>(null);
  const request = useRef<FocusRequest | null>(null);

  const register = useCallback((id: string, element: HTMLLIElement | null): void => {
    if (element) rows.current.set(id, element);
    else rows.current.delete(id);
  }, []);

  const onSuccess = (item: DashboardItem, outcome: ActionOutcome): void => {
    const index = items.findIndex((i) => i.id === item.id);
    setFailure(null);
    setOffer(outcome.offer ?? null);
    onAnnounce(outcome.message);
    request.current = {
      candidates: [
        item.id,
        ...items.slice(index + 1).map((i) => i.id),
        ...items
          .slice(0, Math.max(index, 0))
          .reverse()
          .map((i) => i.id),
      ],
      since: dataUpdatedAt,
    };
  };

  // Once the refetch after an action has landed, move the focus to the item that took the place of the actioned one.
  useEffect(() => {
    const pending = request.current;
    if (!pending || isFetching || dataUpdatedAt <= pending.since) return;
    const target = pending.candidates
      .map((id) => rows.current.get(id))
      .find((el) => el !== undefined);
    (target ?? headingRef.current)?.focus();
    request.current = null;
  }, [isFetching, dataUpdatedAt, items, headingRef]);

  return (
    <>
      <p className="dashboard-section__count">
        {t('needsAttention.count', { count: items.length })}
      </p>
      {failure ? <Alert tone="danger">{failure}</Alert> : null}
      {offer ? (
        <Alert tone="info" title={tReminders('done.offer.title')}>
          <p>
            {tReminders('done.offer.body', {
              title: offer.title,
              petName: petNames.get(offer.petId) ?? '',
              date: format.formatDate(offer.date),
            })}
          </p>
          <div className="dashboard-actions">
            <Button
              onClick={() => {
                void navigate(`/app/pets/${encodeURIComponent(offer.petId)}/records/new`, {
                  state: { prefill: offer },
                });
              }}
            >
              {tReminders('done.offer.accept')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setOffer(null);
              }}
            >
              {tReminders('done.offer.decline')}
            </Button>
          </div>
        </Alert>
      ) : null}
      <ul className="dashboard-list">
        {items.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            petName={petNames.get(item.petId) ?? ''}
            onSuccess={onSuccess}
            onFailure={setFailure}
            register={register}
          />
        ))}
      </ul>
    </>
  );
}
