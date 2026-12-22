// User detail for support [US-065] [FR-191] [FR-192] [FR-195] [NFR-022]: metadata only (no pet data),
// dates in the staff time zone, the 7 support actions, roles editor for admins.
import { type StaffRole, type UserMetadata } from '@truffe-pet-health/shared/api/admin';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { type AdminUserAction, useUserMetadata } from '../api/admin.ts';
import { ApiClientError } from '../api/client.ts';
import { useSession } from '../api/queries.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import { Alert, Button, DescriptionList, type DescriptionItem } from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';
import { ActionDialog } from './ActionDialog.tsx';
import { actionLabel, type Translate } from './labels.ts';
import { RolesEditor } from './RolesEditor.tsx';

function availableActions(user: UserMetadata): AdminUserAction[] {
  if (user.status === 'deleting') return [];
  const actions: AdminUserAction[] = [user.status === 'disabled' ? 'enable' : 'disable'];
  if (user.verification === 'unconfirmed') actions.push('resend-verification');
  actions.push('quota-reset');
  if (user.emailDeliveryStatus === 'suppressed') actions.push('suppression-clear');
  if (user.mfaEnabled) actions.push('mfa-reset');
  actions.push('deletion');
  return actions;
}

export function UserDetail({ roles }: { roles: readonly StaffRole[] }): ReactElement {
  const { t } = useTranslation(['admin', 'errors']);
  const tt = t as unknown as Translate;
  const { userId } = useParams<{ userId: string }>();
  const format = useUserFormat();
  const query = useUserMetadata(userId);
  const session = useSession(false);
  const [action, setAction] = useState<AdminUserAction | null>(null);
  const [done, setDone] = useState<AdminUserAction | null>(null);

  const back = (
    <p>
      <Link to="/admin/users">{t('admin:search.back')}</Link>
    </p>
  );
  if (query.isPending) return <p role="status">{t('admin:states.loading')}</p>;
  if (query.isError) {
    const notFound = query.error instanceof ApiClientError && query.error.status === 404;
    return (
      <section className="page">
        {back}
        <Alert tone={notFound ? 'info' : 'danger'}>
          {notFound ? t('admin:search.noResult') : errorText(t, query.error)}
        </Alert>
        {notFound ? null : (
          <Button variant="secondary" onClick={() => void query.refetch()}>
            {t('admin:states.retry')}
          </Button>
        )}
      </section>
    );
  }

  const user = query.data;
  const yesNo = (value: boolean): string => t(value ? 'admin:metadata.yes' : 'admin:metadata.no');
  const items: DescriptionItem[] = [
    { key: 'sub', term: t('admin:metadata.sub'), description: <code>{user.userId}</code> },
    {
      key: 'status',
      term: t('admin:metadata.status'),
      description: t(`admin:status.${user.status}`),
    },
    {
      key: 'verification',
      term: t('admin:metadata.verification'),
      description: t(
        user.verification === 'confirmed'
          ? 'admin:metadata.confirmed'
          : 'admin:metadata.unconfirmed',
      ),
    },
    {
      key: 'createdAt',
      term: t('admin:metadata.createdAt'),
      description: format.formatDateTime(user.createdAt),
    },
    {
      key: 'lastSignIn',
      term: t('admin:metadata.lastSignIn'),
      description: user.lastSignInAt
        ? format.formatDateTime(user.lastSignInAt)
        : t('admin:metadata.never'),
    },
    { key: 'mfa', term: t('admin:metadata.mfa'), description: yesNo(user.mfaEnabled) },
    {
      key: 'roles',
      term: t('admin:metadata.roles'),
      description: user.roles.length
        ? user.roles.map((role) => tt(`admin:roles.role.${role}`)).join(', ')
        : t('admin:metadata.none'),
    },
    {
      key: 'quota',
      term: t('admin:metadata.exportQuota'),
      description: t('admin:metadata.quotaValue', {
        used: format.formatNumber(user.quota.used),
        limit: format.formatNumber(user.quota.limit),
        month: user.quota.month,
      }),
    },
    {
      key: 'content',
      term: t('admin:metadata.content'),
      description: t('admin:metadata.contentValue', {
        pets: format.formatNumber(user.counts.pets),
        documents: format.formatNumber(user.counts.documents),
        imports: format.formatNumber(user.counts.imports),
      }),
    },
    {
      key: 'email',
      term: t('admin:metadata.emailDelivery'),
      description: t(
        user.emailDeliveryStatus === 'suppressed'
          ? 'admin:metadata.suppressed'
          : 'admin:metadata.delivering',
      ),
    },
  ];
  const actions = availableActions(user);

  return (
    <section className="page">
      {back}
      <PageHeading>{t('admin:metadata.title')}</PageHeading>
      <p>{t('admin:metadata.zoneNote', { timeZone: format.timeZone })}</p>
      <div aria-live="polite">
        {done ? (
          <Alert tone="success">
            {t(done === 'deletion' ? 'admin:actions.deletionAccepted' : 'admin:actions.done')}
          </Alert>
        ) : null}
      </div>
      <DescriptionList items={items} />
      <section aria-labelledby="actions-title" className="admin-section">
        <h2 id="actions-title">{t('admin:actions.title')}</h2>
        {actions.length === 0 ? (
          <p>{t('admin:actions.unavailable')}</p>
        ) : (
          <ul className="admin-actions">
            {actions.map((name) => (
              <li key={name}>
                <Button
                  variant={name === 'deletion' ? 'danger' : 'secondary'}
                  onClick={() => {
                    setDone(null);
                    setAction(name);
                  }}
                >
                  {actionLabel(tt, name)}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {roles.includes('admin') ? <RolesEditor user={user} selfId={session.data?.sub} /> : null}
      <ActionDialog
        action={action}
        userId={user.userId}
        onClose={() => setAction(null)}
        onDone={setDone}
      />
    </section>
  );
}
