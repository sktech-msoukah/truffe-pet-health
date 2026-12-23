// Audit log viewer [US-066] [FR-194] [NFR-022]: filters (range <= 31 days, actor, target, action),
// cursor pagination, times in the admin's zone.
import {
  AuditQuerySchema,
  KNOWN_AUDIT_ACTIONS,
  AuditPageSchema,
  type AuditPage,
  type AuditQuery,
} from '@truffe-pet-health/shared/api/admin';
import { useQueries } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { adminKeys, auditSearch } from '../api/admin.ts';
import { apiRequest } from '../api/client.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DataTable,
  Select,
  TextField,
  type DataTableColumn,
} from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';
import { auditActionLabel, type Translate } from './labels.ts';

type Entry = AuditPage['items'][number];
type Filters = Pick<AuditQuery, 'from' | 'to' | 'actor' | 'target' | 'action'>;
interface Draft {
  from: string;
  to: string;
  actor: string;
  target: string;
  action: string;
}
const EMPTY: Draft = { from: '', to: '', actor: '', target: '', action: '' };

function toFilters(draft: Draft): Partial<AuditQuery> {
  const out: Partial<AuditQuery> = {};
  for (const key of ['from', 'to', 'actor', 'target', 'action'] as const) {
    if (draft[key] !== '') out[key] = draft[key];
  }
  return out;
}

export function AuditLog(): ReactElement {
  const { t } = useTranslation(['admin', 'errors']);
  const tt = t as unknown as Translate;
  const format = useUserFormat();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [filters, setFilters] = useState<Partial<Filters>>({});
  const [cursors, setCursors] = useState<readonly (string | undefined)[]>([undefined]);
  const [rangeError, setRangeError] = useState<string | null>(null);

  const pages = useQueries({
    queries: cursors.map((cursor) => {
      const query: Partial<AuditQuery> = cursor ? { ...filters, cursor } : filters;
      return {
        queryKey: adminKeys.audit(query),
        queryFn: () =>
          apiRequest(`/v1/admin/audit${auditSearch(query)}`, { schema: AuditPageSchema }),
      };
    }),
  });
  const last = pages[pages.length - 1];
  const rows: Entry[] = pages.flatMap((page) => page.data?.items ?? []);
  const failed = pages.find((page) => page.isError);
  const loading = pages.some((page) => page.isPending);
  const nextCursor = last?.data?.nextCursor;

  function onApply(event: FormEvent): void {
    event.preventDefault();
    const parsed = AuditQuerySchema.safeParse(toFilters(draft));
    if (!parsed.success) {
      const code = parsed.error.issues.map(
        (i) => (i as { params?: { code?: string } }).params?.code,
      );
      setRangeError(
        code.includes('range_inverted')
          ? t('admin:audit.filters.rangeInverted')
          : code.includes('range_too_long')
            ? t('admin:audit.filters.rangeTooLong')
            : t('admin:states.error'),
      );
      return;
    }
    setRangeError(null);
    setCursors([undefined]);
    setFilters(toFilters(draft));
  }

  function onReset(): void {
    setDraft(EMPTY);
    setRangeError(null);
    setCursors([undefined]);
    setFilters({});
  }

  const set =
    (key: keyof Draft) =>
    (event: { target: { value: string } }): void =>
      setDraft((d) => ({ ...d, [key]: event.target.value }));

  const columns: DataTableColumn<Entry>[] = [
    {
      key: 'date',
      header: t('admin:audit.columns.date'),
      cell: (r) => format.formatDateTime(r.at),
    },
    {
      key: 'action',
      header: t('admin:audit.columns.action'),
      cell: (r) => (
        <>
          {auditActionLabel(tt, r.action)} <code>{r.action}</code>
        </>
      ),
    },
    { key: 'actor', header: t('admin:audit.columns.actor'), cell: (r) => r.actorId },
    {
      key: 'target',
      header: t('admin:audit.columns.target'),
      cell: (r) => `${r.targetType}:${r.targetId}`,
    },
    {
      key: 'reason',
      header: t('admin:audit.columns.reason'),
      cell: (r) => r.reason ?? t('admin:audit.noReason'),
    },
  ];

  return (
    <section className="page">
      <PageHeading>{t('admin:audit.title')}</PageHeading>
      <p>{t('admin:metadata.zoneNote', { timeZone: format.timeZone })}</p>
      <form noValidate onSubmit={onApply} onReset={onReset} className="form">
        <TextField
          label={t('admin:audit.filters.from')}
          type="date"
          value={draft.from}
          onChange={set('from')}
        />
        <TextField
          label={t('admin:audit.filters.to')}
          type="date"
          value={draft.to}
          onChange={set('to')}
          error={rangeError ?? undefined}
        />
        <TextField
          label={t('admin:audit.filters.actor')}
          value={draft.actor}
          onChange={set('actor')}
          autoComplete="off"
        />
        <TextField
          label={t('admin:audit.filters.target')}
          value={draft.target}
          onChange={set('target')}
          autoComplete="off"
        />
        <Select
          label={t('admin:audit.filters.action')}
          value={draft.action}
          onChange={set('action')}
        >
          <option value="">{t('admin:audit.filters.all')}</option>
          {KNOWN_AUDIT_ACTIONS.map((code) => (
            <option key={code} value={code}>
              {auditActionLabel(tt, code)}
            </option>
          ))}
        </Select>
        <Button type="submit">{t('admin:audit.filters.apply')}</Button>
        <Button type="reset" variant="secondary">
          {t('admin:audit.filters.reset')}
        </Button>
      </form>
      <div aria-live="polite">
        {failed ? <Alert tone="danger">{errorText(t, failed.error)}</Alert> : null}
        {loading ? <p role="status">{t('admin:states.loading')}</p> : null}
      </div>
      {!loading && !failed ? (
        <DataTable
          caption={t('admin:audit.caption')}
          columns={columns}
          rows={rows}
          rowKey={(r) =>
            `${r.at}|${r.actorId}|${r.action}|${r.targetType}:${r.targetId}|${r.correlationId ?? ''}`
          }
          emptyMessage={t('admin:audit.empty')}
        />
      ) : null}
      {nextCursor && !failed ? (
        <Button
          variant="secondary"
          loading={last?.isFetching}
          loadingLabel={t('admin:audit.loadingMore')}
          onClick={() => setCursors((c) => [...c, nextCursor])}
        >
          {t('admin:audit.loadMore')}
        </Button>
      ) : null}
    </section>
  );
}
