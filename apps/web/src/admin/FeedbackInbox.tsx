// Back office feedback inbox [US-072] [FR-212] [NFR-022] (CL-20, CL-27): status and category filters, list most recent
// first, "Load more" over the cursor. Rules editors only read rule errors (the server filters; the client asks for it).
import { FEEDBACK_CATEGORIES } from '@truffe-pet-health/shared/feedback/limits';
import { type StaffRole } from '@truffe-pet-health/shared/api/admin';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DataTable,
  Select,
  Skeleton,
  UserText,
  type DataTableColumn,
} from '../components/ui/index.ts';
import '../styles/admin-governance.css';
import { useFeedbackList, type FeedbackCategory, type FeedbackPage } from './api-feedback.ts';

type Item = FeedbackPage['items'][number];

export const rulesEditorOnly = (roles: readonly StaffRole[]): boolean =>
  roles.includes('rules-editor') && !roles.includes('support') && !roles.includes('admin');

export const feedbackPath = (userId: string, feedbackId: string): string =>
  `/admin/feedback/${encodeURIComponent(userId)}/${encodeURIComponent(feedbackId)}`;

export function FeedbackInbox({ roles }: { roles: readonly StaffRole[] }): ReactElement {
  const { t } = useTranslation('feedback');
  const format = useUserFormat();
  const readOnly = rulesEditorOnly(roles);
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const [params] = useSearchParams();
  const [category, setCategory] = useState<FeedbackCategory | ''>(
    () => FEEDBACK_CATEGORIES.find((c) => c === params.get('category')) ?? '',
  );
  const effective: FeedbackCategory | undefined = readOnly
    ? 'rule_error'
    : category === ''
      ? undefined
      : category;
  const list = useFeedbackList({ status, ...(effective ? { category: effective } : {}) });
  const rows: Item[] = list.data?.pages.flatMap((page) => page.items) ?? [];

  const columns: DataTableColumn<Item>[] = [
    {
      key: 'text',
      header: t('inbox.columns.text'),
      rowHeader: true,
      cell: (r) => (
        <Link to={feedbackPath(r.userId, r.feedbackId)}>
          <UserText>{r.textPreview}</UserText>
        </Link>
      ),
    },
    {
      key: 'date',
      header: t('inbox.columns.date'),
      cell: (r) => format.formatDateTime(r.createdAt),
    },
    {
      key: 'category',
      header: t('inbox.columns.category'),
      cell: (r) => t(`categories.${r.category}`),
    },
    {
      key: 'status',
      header: t('inbox.columns.status'),
      cell: (r) => t(`inbox.status.${r.status}`),
    },
    {
      key: 'reporter',
      header: t('inbox.columns.reporter'),
      cell: (r) => <code>{r.userId}</code>,
    },
  ];

  return (
    <section className="page">
      <PageHeading>{t('inbox.title')}</PageHeading>
      {readOnly ? <p className="admin-fb__notice">{t('inbox.rulesEditorNotice')}</p> : null}
      <form
        className="admin-fb__filters"
        aria-label={t('inbox.filters.legend')}
        onSubmit={(event) => event.preventDefault()}
      >
        <Select
          label={t('inbox.filters.status')}
          value={status}
          onChange={(event) => setStatus(event.target.value === 'resolved' ? 'resolved' : 'open')}
        >
          <option value="open">{t('inbox.status.open')}</option>
          <option value="resolved">{t('inbox.status.resolved')}</option>
        </Select>
        {readOnly ? null : (
          <Select
            label={t('inbox.filters.category')}
            value={category}
            onChange={(event) => {
              const value = event.target.value;
              setCategory(FEEDBACK_CATEGORIES.find((c) => c === value) ?? '');
            }}
          >
            <option value="">{t('inbox.filters.allCategories')}</option>
            {FEEDBACK_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`categories.${c}`)}
              </option>
            ))}
          </Select>
        )}
      </form>
      {list.isPending ? (
        <Skeleton size="list" label={t('inbox.loading')} />
      ) : list.isError ? (
        <>
          <Alert tone="danger">{t('inbox.error')}</Alert>
          <p>
            <Button variant="secondary" onClick={() => void list.refetch()}>
              {t('inbox.retry')}
            </Button>
          </p>
        </>
      ) : (
        <>
          <DataTable
            caption={t('inbox.caption')}
            columns={columns}
            rows={rows}
            rowKey={(r) => `${r.userId}/${r.feedbackId}`}
            emptyMessage={t('inbox.empty')}
          />
          {list.hasNextPage ? (
            <p>
              <Button
                variant="secondary"
                loading={list.isFetchingNextPage}
                loadingLabel={t('inbox.loadingMore')}
                onClick={() => void list.fetchNextPage()}
              >
                {t('inbox.loadMore')}
              </Button>
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
