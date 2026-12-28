// Back office feedback detail [US-072] [FR-212] [NFR-022] (CL-20 to CL-22, CL-27): plain-text text, import reference,
// page permission state with its end date, "View page" for support only (006 `PageImage` and zoom; the address stays in
// memory, 60 s, never logged), "Mark as resolved" with confirmation and conflict handling, link to the user record.
import { type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { ApiClientError } from '../api/client.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { PageImage } from '../documents/components/PageImage.tsx';
import {
  Alert,
  Button,
  DescriptionList,
  Dialog,
  Skeleton,
  UserText,
  ZOOM_STEPS,
  ZoomControls,
  zoomClass,
  type DescriptionItem,
  type ZoomStep,
} from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';
import '../styles/admin-governance.css';
import { canManageUsers } from './AdminLayout.tsx';
import {
  feedbackConflict,
  feedbackPageRefusal,
  useFeedbackDetail,
  useFeedbackPageUrl,
  useResolveFeedback,
  type FeedbackDetail as Detail,
} from './api-feedback.ts';

/** Wire reasons (snake_case) to the camelCase keys of `errors:reason`. */
const REFUSAL_KEYS = {
  no_page_permission: 'noPagePermission',
  page_permission_ended: 'pagePermissionEnded',
  page_unavailable: 'pageUnavailable',
} as const;

// The page image dimensions are not part of the contract: the frame reserves a portrait page.
const PAGE_WIDTH = 1200;
const PAGE_HEIGHT = 1600;

function SourcePage({
  userId,
  feedbackId,
  onClose,
}: {
  userId: string;
  feedbackId: string;
  onClose: () => void;
}): ReactElement {
  const { t } = useTranslation(['feedback', 'errors', 'documents']);
  const format = useUserFormat();
  const page = useFeedbackPageUrl(userId, feedbackId, true);
  const [zoom, setZoom] = useState<ZoomStep>(100);

  function step(direction: 1 | -1): void {
    const index = ZOOM_STEPS.indexOf(zoom) + direction;
    const next = ZOOM_STEPS[Math.min(Math.max(index, 0), ZOOM_STEPS.length - 1)];
    if (next !== undefined) setZoom(next);
  }
  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') step(1);
    else if (event.key === '-' || event.key === '_') step(-1);
    else if (event.key === '0') setZoom(100);
    else return;
    event.preventDefault();
  }

  const refusal = page.isError ? feedbackPageRefusal(page.error) : undefined;
  const refusalKey = refusal ? REFUSAL_KEYS[refusal as keyof typeof REFUSAL_KEYS] : undefined;
  return (
    <section className="admin-fb__page" aria-label={t('feedback:page.alt')}>
      <div className="admin-fb__actions">
        <Button variant="secondary" onClick={onClose}>
          {t('feedback:page.close')}
        </Button>
        {page.data ? (
          <ZoomControls
            zoom={zoom}
            onZoomChange={setZoom}
            groupLabel={t('documents:zoom.label')}
            zoomInLabel={t('feedback:page.zoomIn')}
            zoomOutLabel={t('feedback:page.zoomOut')}
            resetLabel={t('feedback:page.zoomReset')}
            levelText={format.formatNumber(zoom / 100, { style: 'percent' })}
            keyHint={t('documents:zoom.shortcutHint')}
          />
        ) : null}
      </div>
      {page.isPending ? <Skeleton size="card" label={t('feedback:page.loading')} /> : null}
      {page.isError ? (
        <>
          <Alert tone="warning">
            {refusalKey ? t(`errors:reason.${refusalKey}`) : t('feedback:page.failed')}
          </Alert>
          {refusalKey ? null : (
            <p>
              <Button variant="secondary" onClick={() => void page.refetch()}>
                {t('feedback:detail.retry')}
              </Button>
            </p>
          )}
        </>
      ) : null}
      {page.data ? (
        <>
          <p className="admin-fb__notice">{t('feedback:page.notice')}</p>
          {/* The frame scrolls the zoomed page, so it must be reachable by keyboard (WCAG 2.1.1). */}
          {/* eslint-disable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
          <div
            className="admin-fb__frame"
            role="region"
            aria-label={t('feedback:page.alt')}
            tabIndex={0}
            onKeyDown={onKeyDown}
          >
            <div className={zoomClass(zoom)}>
              <PageImage
                url={page.data.url}
                width={PAGE_WIDTH}
                height={PAGE_HEIGHT}
                alt={t('feedback:page.alt')}
                onExpired={() => void page.refetch()}
              />
            </div>
            {/* eslint-enable jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions */}
          </div>
        </>
      ) : null}
    </section>
  );
}

export function FeedbackDetail({ roles }: { roles: readonly StaffRole[] }): ReactElement {
  const { t } = useTranslation(['feedback', 'errors']);
  const format = useUserFormat();
  const { userId, feedbackId } = useParams();
  const detail = useFeedbackDetail(userId, feedbackId);
  const resolve = useResolveFeedback();
  const [showPage, setShowPage] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [done, setDone] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);

  const back = (
    <p>
      <Link to="/admin/feedback" className="admin-fb__back">
        {t('feedback:detail.back')}
      </Link>
    </p>
  );
  if (detail.isPending) {
    return (
      <section className="page">
        <PageHeading>{t('feedback:detail.title')}</PageHeading>
        <Skeleton size="card" label={t('feedback:detail.loading')} />
      </section>
    );
  }
  if (detail.isError) {
    const missing = detail.error instanceof ApiClientError && detail.error.status === 404;
    return (
      <section className="page">
        <PageHeading>{t('feedback:detail.title')}</PageHeading>
        <Alert tone="danger">
          {missing ? t('feedback:detail.notFound') : t('feedback:detail.error')}
        </Alert>
        {missing ? null : (
          <p>
            <Button variant="secondary" onClick={() => void detail.refetch()}>
              {t('feedback:detail.retry')}
            </Button>
          </p>
        )}
        {back}
      </section>
    );
  }

  const item: Detail = detail.data;
  const staffCanResolve = roles.includes('support') || roles.includes('admin');
  const canResolve = staffCanResolve && item.canResolve !== false && item.status === 'open';
  const canViewPage =
    roles.includes('support') && item.canViewPage !== false && item.importRef !== undefined;
  const conflict = resolve.isError ? feedbackConflict(resolve.error) : undefined;

  const permissionText =
    item.pagePermission.state === 'active' && item.pagePermission.until
      ? t('feedback:permission.active', { date: format.formatDateTime(item.pagePermission.until) })
      : t(`feedback:permission.${item.pagePermission.state}`);

  const items: DescriptionItem[] = [
    {
      key: 'category',
      term: t('feedback:detail.category'),
      description: t(`feedback:categories.${item.category}`),
    },
    {
      key: 'status',
      term: t('feedback:detail.status'),
      description: (
        <>
          {t(`feedback:inbox.status.${item.status}`)}
          {item.resolvedAt
            ? ` (${t('feedback:detail.resolvedOn', { date: format.formatDate(item.resolvedAt) })})`
            : ''}
        </>
      ),
    },
    {
      key: 'createdAt',
      term: t('feedback:detail.createdAt'),
      description: format.formatDateTime(item.createdAt),
    },
    {
      key: 'reporter',
      term: t('feedback:detail.reporter'),
      description: canManageUsers(roles) ? (
        <Link to={`/admin/users/${encodeURIComponent(item.userId)}`}>
          {t('feedback:detail.reporterLink')} <code>{item.userId}</code>
        </Link>
      ) : (
        <code>{item.userId}</code>
      ),
    },
    ...(item.context?.screen
      ? [
          {
            key: 'screen',
            term: t('feedback:detail.screen'),
            description: <code>{item.context.screen}</code>,
          },
        ]
      : []),
    {
      key: 'importRef',
      term: t('feedback:detail.importRef'),
      description: item.importRef ? (
        <>
          <code>{item.importRef.importId}</code>, {t('feedback:detail.proposal')}{' '}
          <code>{item.importRef.proposalId}</code>, {t('feedback:detail.field')}{' '}
          <code>{item.importRef.field}</code>, {t('feedback:detail.page')} {item.importRef.page}
        </>
      ) : (
        t('feedback:detail.noRef')
      ),
    },
    { key: 'permission', term: t('feedback:permission.label'), description: permissionText },
  ];

  function onConfirm(): void {
    resolve.mutate(
      { userId: item.userId, feedbackId: item.feedbackId, version: item.version },
      {
        onSuccess: () => {
          setShowPage(false);
          setConfirming(false);
          setDone(true);
        },
        onError: () => setConfirming(false),
      },
    );
  }

  return (
    <section className="page admin-fb__detail">
      <PageHeading>{t('feedback:detail.title')}</PageHeading>
      {back}
      <DescriptionList items={items} />
      <div>
        <h2>{t('feedback:detail.text')}</h2>
        <UserText as="p" className="admin-fb__text">
          {item.text}
        </UserText>
      </div>
      <div aria-live="polite">
        {done ? <Alert tone="success">{t('feedback:resolve.done')}</Alert> : null}
        {resolve.isError ? (
          <Alert tone="danger">
            {conflict ? errorText(t, resolve.error) : t('feedback:resolve.failed')}
          </Alert>
        ) : null}
      </div>
      <div className="admin-fb__actions">
        {canViewPage && item.status === 'open' && !showPage ? (
          <Button variant="secondary" onClick={() => setShowPage(true)}>
            {t('feedback:page.view')}
          </Button>
        ) : null}
        {canResolve ? (
          <Button ref={opener} onClick={() => setConfirming(true)}>
            {t('feedback:resolve.action')}
          </Button>
        ) : null}
      </div>
      {showPage && item.status === 'open' && canViewPage ? (
        <SourcePage
          userId={item.userId}
          feedbackId={item.feedbackId}
          onClose={() => setShowPage(false)}
        />
      ) : null}
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        busy={resolve.isPending}
        title={t('feedback:resolve.confirmTitle')}
        description={t('feedback:resolve.confirmBody')}
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() => setConfirming(false)}
              disabled={resolve.isPending}
            >
              {t('feedback:resolve.cancel')}
            </Button>
            <Button
              onClick={onConfirm}
              loading={resolve.isPending}
              loadingLabel={t('feedback:resolve.working')}
            >
              {t('feedback:resolve.confirm')}
            </Button>
          </>
        }
      />
    </section>
  );
}
