// Back office metrics page `/admin/metrics` [US-070] [FR-206] [NFR-022] (CL-13 to CL-18): month picker, three
// current / previous / change tables, AI spend and goals G1 to G8. Read only. A missing value is always worded
// ("not collected"), never an empty cell or 0; every status is a word plus an icon.
import { type DurationPercentile, type MetricsResponse } from './types.ts';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import type { TFunction } from 'i18next';
import type enAdmin from '@truffe-pet-health/shared/i18n/en/admin.json';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../../account/useUserFormat.ts';
import { PageHeading } from '../../app/PageHeading.tsx';
import {
  Alert,
  Banner,
  Button,
  DataTable,
  DescriptionList,
  Select,
  Skeleton,
  StatusBadge,
  UsageMeter,
  type BadgeStatus,
  type DataTableColumn,
} from '../../components/ui/index.ts';
import '../../styles/admin-governance.css';
import './metrics.css';
import { currentUtcMonth, monthOptions, useMetrics } from './api.ts';

type TFn = TFunction<'admin'>;

// Literal key unions taken from the admin catalogue, so i18next checks every dynamic key.
type MetricKey = keyof typeof enAdmin.metrics.metrics;
const metricKey = (k: MetricKey) => `metrics.metrics.${k}` as const;

interface Row {
  key: string;
  label: string;
  current: ReactNode;
  previous: ReactNode;
  change: ReactNode;
}

interface Fmt {
  t: TFn;
  num: (n: number) => string;
  pct: (n: number) => string;
  usd: (n: number) => string;
  month: (m: string) => string;
  /** Colon with the French no-break space before it. */
  colon: string;
}

const GOAL_BADGE: Record<'met' | 'not_met' | 'not_enough_data', BadgeStatus> = {
  met: 'done',
  not_met: 'overdue',
  not_enough_data: 'skipped',
};
const GOAL_STATUS_KEY = {
  met: 'met',
  not_met: 'notMet',
  not_enough_data: 'notEnoughData',
} as const;

function useFmt(): Fmt {
  const { t } = useTranslation('admin');
  const format = useUserFormat();
  return useMemo(
    () => ({
      t,
      num: (v) => format.formatNumber(v, { maximumFractionDigits: 1 }),
      pct: (v) =>
        format.formatNumber(v, {
          style: 'percent',
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        }),
      usd: (v) => format.formatNumber(v, { style: 'currency', currency: 'USD' }),
      // A date-only string is a calendar date (no zone shift): drop the 3-character day part of the shared layout.
      month: (v) => format.formatDate(`${v}-01`).slice(3),
      colon: format.lang.startsWith('fr') ? ' :' : ':',
    }),
    [t, format],
  );
}

const muted = (text: string): ReactElement => <span className="admin-metrics__muted">{text}</span>;

function reasonText(f: Fmt, reason: string | undefined): ReactElement {
  if (reason === 'email_disabled') return muted(f.t('metrics.status.emailDisabled'));
  if (reason === 'window_not_complete') return muted(f.t('metrics.status.notEnoughData'));
  return muted(f.t('metrics.status.notCollected'));
}

function count(f: Fmt, m: { value: number | null; reason?: string | undefined }): ReactNode {
  return m.value === null ? reasonText(f, m.reason) : f.num(m.value);
}

function ratio(
  f: Fmt,
  r: { value: number | null; numerator: number | null; reason?: string | undefined },
): ReactNode {
  return r.value === null ? reasonText(f, r.reason) : f.pct(r.value);
}

function countAndRate(
  f: Fmt,
  c: { value: number | null; reason?: string | undefined },
  r: { value: number | null },
): ReactNode {
  if (c.value === null) return reasonText(f, undefined);
  return r.value === null ? f.num(c.value) : `${f.num(c.value)} (${f.pct(r.value)})`;
}

function duration(f: Fmt, d: DurationPercentile): ReactNode {
  if (d.upperBoundSeconds === null) return reasonText(f, undefined);
  return f.t(d.overMax ? 'metrics.metrics.importsTimeOver' : 'metrics.metrics.importsTimeBucket', {
    seconds: d.upperBoundSeconds,
  });
}

/** Signed difference with a word for screen readers; the arrow is decorative (no colour-only meaning). */
function change(f: Fmt, cur: number | null, prev: number | null, asRatio = false): ReactNode {
  if (cur === null || prev === null) return muted(f.t('metrics.change.none'));
  const diff = cur - prev;
  const sign = diff > 0 ? '+' : '';
  const text = asRatio ? `${sign}${f.pct(diff)}` : `${sign}${f.num(diff)}`;
  const word = f.t(
    diff > 0 ? 'metrics.change.up' : diff < 0 ? 'metrics.change.down' : 'metrics.change.same',
  );
  const arrow = diff > 0 ? '↑' : diff < 0 ? '↓' : '=';
  return (
    <span>
      <span aria-hidden="true">{arrow} </span>
      {diff === 0 ? null : <span>{text}</span>}
      <span className={diff === 0 ? undefined : 'visually-hidden'}>
        {diff === 0 ? word : `, ${word}`}
      </span>
    </span>
  );
}

function countRow(
  f: Fmt,
  key: string,
  label: string,
  cur: { value: number | null; reason?: string | undefined },
  prev: { value: number | null; reason?: string | undefined },
): Row {
  return {
    key,
    label,
    current: count(f, cur),
    previous: count(f, prev),
    change: change(f, cur.value, prev.value),
  };
}

function ratioRow(
  f: Fmt,
  key: string,
  label: string,
  cur: { value: number | null; numerator: number | null; reason?: string | undefined },
  prev: { value: number | null; numerator: number | null; reason?: string | undefined },
): Row {
  return {
    key,
    label,
    current: ratio(f, cur),
    previous: ratio(f, prev),
    change: change(f, cur.value, prev.value, true),
  };
}

function activityRows(f: Fmt, d: MetricsResponse): Row[] {
  const { current: c, previous: p } = d;
  const mm = metricKey;
  const species = [
    ['petsDog', 'dog'],
    ['petsCat', 'cat'],
    ['petsOther', 'ferret'],
  ] as const;
  return [
    countRow(f, 'signups', f.t(mm('signups')), c.signups, p.signups),
    countRow(f, 'verified', f.t(mm('verifiedUsers')), c.verifiedUsers, p.verifiedUsers),
    countRow(f, 'mau', f.t(mm('monthlyActiveUsers')), c.monthlyActiveUsers, p.monthlyActiveUsers),
    ...species.map(([k, s]) =>
      countRow(
        f,
        k,
        `${f.t(mm('petsBySpecies'))}${f.colon} ${f.t(mm(k))}`,
        c.petsCreated[s],
        p.petsCreated[s],
      ),
    ),
  ];
}

function importRows(f: Fmt, d: MetricsResponse): Row[] {
  const { current: c, previous: p } = d;
  const mm = (k: MetricKey) => f.t(metricKey(k));
  return [
    countRow(f, 'sub', mm('importsSubmitted'), c.imports.submitted, p.imports.submitted),
    countRow(f, 'ready', mm('importsReady'), c.imports.ready, p.imports.ready),
    countRow(f, 'failed', mm('importsFailed'), c.imports.failed, p.imports.failed),
    countRow(f, 'conf', mm('importsConfirmed'), c.imports.confirmed, p.imports.confirmed),
    ratioRow(f, 'ok', mm('importsSuccessRate'), c.imports.successRate, p.imports.successRate),
    ratioRow(f, 'ko', mm('importsFailureRate'), c.imports.failureRate, p.imports.failureRate),
    {
      key: 'med',
      label: mm('importsMedianTime'),
      current: duration(f, c.imports.medianSeconds),
      previous: duration(f, p.imports.medianSeconds),
      change: muted(f.t('metrics.change.none')),
    },
    {
      key: 'p95',
      label: mm('importsP95Time'),
      current: duration(f, c.imports.p95Seconds),
      previous: duration(f, p.imports.p95Seconds),
      change: muted(f.t('metrics.change.none')),
    },
    ratioRow(f, 'edit', mm('fieldEditRate'), c.fieldEditRate, p.fieldEditRate),
  ];
}

function messageRows(f: Fmt, d: MetricsResponse): Row[] {
  const { current: c, previous: p } = d;
  const mm = (k: MetricKey) => f.t(metricKey(k));
  return [
    countRow(f, 'inapp', mm('remindersInApp'), c.remindersSent.inapp, p.remindersSent.inapp),
    countRow(f, 'email', mm('remindersEmail'), c.remindersSent.email, p.remindersSent.email),
    {
      key: 'bounce',
      label: mm('emailBounces'),
      current: countAndRate(f, c.email.bounces, c.email.bounceRate),
      previous: countAndRate(f, p.email.bounces, p.email.bounceRate),
      change: change(f, c.email.bounces.value, p.email.bounces.value),
    },
    {
      key: 'complaint',
      label: mm('emailComplaints'),
      current: countAndRate(f, c.email.complaints, c.email.complaintRate),
      previous: countAndRate(f, p.email.complaints, p.email.complaintRate),
      change: change(f, c.email.complaints.value, p.email.complaints.value),
    },
    countRow(f, 'export', mm('exportRequests'), c.exportRequests, p.exportRequests),
    countRow(f, 'delete', mm('deletionRequests'), c.deletionRequests, p.deletionRequests),
    countRow(f, 'travel', mm('travelChecks'), c.travelChecks.total, p.travelChecks.total),
  ];
}

function MetricTable({
  title,
  caption,
  rows,
  f,
  monthLabel,
  previousLabel,
}: {
  title: string;
  caption: string;
  rows: Row[];
  f: Fmt;
  monthLabel: string;
  previousLabel: string;
}): ReactElement {
  const columns: DataTableColumn<Row>[] = [
    {
      key: 'metric',
      header: f.t('metrics.tables.columns.metric'),
      rowHeader: true,
      cell: (r) => r.label,
    },
    {
      key: 'current',
      header: `${f.t('metrics.tables.columns.current')} (${monthLabel})`,
      cell: (r) => <span className="admin-metrics__num">{r.current}</span>,
    },
    {
      key: 'previous',
      header: `${f.t('metrics.tables.columns.previous')} (${previousLabel})`,
      cell: (r) => <span className="admin-metrics__num">{r.previous}</span>,
    },
    { key: 'change', header: f.t('metrics.tables.columns.change'), cell: (r) => r.change },
  ];
  return (
    <section className="admin-metrics__section">
      <h2>{title}</h2>
      <DataTable caption={caption} columns={columns} rows={rows} rowKey={(r) => r.key} />
    </section>
  );
}

interface GoalRow {
  id: MetricsResponse['goals'][number]['id'];
  data: MetricsResponse['goals'][number];
}

function goalValue(f: Fmt, g: MetricsResponse['goals'][number]): ReactNode {
  let main: ReactNode;
  if (g.kind === 'ratio' && g.ratio) main = ratio(f, g.ratio);
  else if (g.kind === 'count' && g.count) main = count(f, g.count);
  else if (g.kind === 'trend' && g.trend) {
    const { current, previous } = g.trend;
    main =
      current === null || current === undefined
        ? reasonText(f, undefined)
        : previous === null || previous === undefined
          ? f.num(current)
          : `${f.num(current)} / ${f.num(previous)}`;
  } else main = reasonText(f, undefined);
  if (g.id !== 'G7') return main;
  return (
    <>
      {g.count ? (
        <span>
          {f.t('metrics.g7.unconfirmed', { count: g.count.value ?? 0 })}
          <br />
        </span>
      ) : (
        <span>
          {main}
          <br />
        </span>
      )}
      <span>{f.t('metrics.g7.generated')}</span>
    </>
  );
}

function GoalsTable({ d, f }: { d: MetricsResponse; f: Fmt }): ReactElement {
  const rows: GoalRow[] = d.goals.map((g) => ({ id: g.id, data: g }));
  const columns: DataTableColumn<GoalRow>[] = [
    {
      key: 'goal',
      header: f.t('metrics.tables.columns.goal'),
      rowHeader: true,
      cell: (r) => f.t(`metrics.goals.${r.id}`),
    },
    {
      key: 'status',
      header: f.t('metrics.tables.columns.status'),
      cell: (r) => (
        <StatusBadge
          status={GOAL_BADGE[r.data.status]}
          label={f.t(`metrics.status.${GOAL_STATUS_KEY[r.data.status]}`)}
        />
      ),
    },
    {
      key: 'value',
      header: f.t('metrics.tables.columns.value'),
      cell: (r) => <span className="admin-metrics__num">{goalValue(f, r.data)}</span>,
    },
    {
      key: 'target',
      header: f.t('metrics.tables.columns.target'),
      cell: (r) => f.t(`metrics.targets.${r.id}`),
    },
  ];
  return (
    <section className="admin-metrics__section">
      <h2>{f.t('metrics.tables.goals')}</h2>
      <DataTable
        caption={f.t('metrics.tables.goalsCaption')}
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
      />
    </section>
  );
}

function AiSpend({ d, f }: { d: MetricsResponse; f: Fmt }): ReactElement {
  const { spentUsd, capUsd, ratio: r } = d.aiSpend;
  const parts = [`${f.usd(spentUsd)} / ${f.usd(capUsd)}`];
  if (r !== null) parts.push(f.t('metrics.metrics.aiSpendRatio', { ratio: r }));
  const b = d.benchmark;
  return (
    <section className="admin-metrics__section">
      <h2>{f.t('metrics.metrics.aiSpend')}</h2>
      <UsageMeter
        label={f.t('metrics.metrics.aiSpend')}
        used={spentUsd}
        max={capUsd}
        valueText={parts.join(' · ')}
      />
      <p className="admin-metrics__note">
        {b
          ? `${f.t('metrics.benchmark.report', { modelId: b.modelId, date: b.passedOn })} (${b.reportRef})${
              b.synthetic ? ` · ${f.t('metrics.benchmark.synthetic')}` : ''
            }`
          : f.t('metrics.benchmark.none')}
      </p>
    </section>
  );
}

function Results({ d, f }: { d: MetricsResponse; f: Fmt }): ReactElement {
  const monthLabel = f.month(d.month);
  const previousLabel = f.month(d.previousMonth);
  const common = { f, monthLabel, previousLabel };
  const since = d.collectedFrom ? d.collectedFrom.slice(0, 10) : null;
  const notCollected = since !== null && d.month < since.slice(0, 7);
  const stock = [
    {
      key: 'v',
      term: f.t('metrics.metrics.verifiedUsersTotal'),
      description: count(f, d.stock.verifiedUsers),
    },
    { key: 'd', term: f.t('metrics.metrics.petsDog'), description: count(f, d.stock.pets.dog) },
    { key: 'c', term: f.t('metrics.metrics.petsCat'), description: count(f, d.stock.pets.cat) },
    {
      key: 'o',
      term: f.t('metrics.metrics.petsOther'),
      description: count(f, d.stock.pets.ferret),
    },
  ];
  return (
    <>
      {notCollected ? (
        <Banner tone="info" label={f.t('metrics.status.notCollected')}>
          {`${f.t('metrics.status.notCollected')}. ${f.t('metrics.month.collectedSince', { date: since })}`}
        </Banner>
      ) : null}
      <MetricTable
        {...common}
        title={f.t('metrics.tables.activity')}
        caption={f.t('metrics.tables.activityCaption')}
        rows={activityRows(f, d)}
      />
      <section className="admin-metrics__section">
        <h2>{f.t('metrics.tables.stock')}</h2>
        <DescriptionList items={stock} />
      </section>
      <MetricTable
        {...common}
        title={f.t('metrics.tables.imports')}
        caption={f.t('metrics.tables.importsCaption')}
        rows={importRows(f, d)}
      />
      <MetricTable
        {...common}
        title={f.t('metrics.tables.email')}
        caption={f.t('metrics.tables.emailCaption')}
        rows={messageRows(f, d)}
      />
      <AiSpend d={d} f={f} />
      <GoalsTable d={d} f={f} />
    </>
  );
}

export function MetricsPage(): ReactElement {
  const f = useFmt();
  const [month, setMonth] = useState(() => currentUtcMonth());
  const query = useMetrics(month);
  const options = useMemo(() => monthOptions(), []);
  const since = query.data?.collectedFrom?.slice(0, 10) ?? null;
  return (
    <section className="page admin-metrics">
      <PageHeading>{f.t('metrics.title')}</PageHeading>
      <p className="admin-metrics__notes">{f.t('metrics.intro')}</p>
      <div className="admin-metrics__header">
        <Select
          label={f.t('metrics.month.label')}
          value={month}
          onChange={(event) => setMonth(event.target.value)}
        >
          {options.map((m) => (
            <option key={m} value={m}>
              {f.month(m)}
            </option>
          ))}
        </Select>
        <p className="admin-metrics__notes">
          {f.t('metrics.month.utc')}
          {since ? ` ${f.t('metrics.month.collectedSince', { date: since })}` : ''}
        </p>
      </div>
      <div aria-busy={query.isFetching} className="admin-metrics">
        {query.isPending ? (
          <Skeleton size="list" count={6} label={f.t('metrics.month.loading')} />
        ) : query.isError ? (
          <div>
            <Alert tone="danger">{f.t('metrics.month.error')}</Alert>
            <p>
              <Button variant="secondary" onClick={() => void query.refetch()}>
                {f.t('metrics.month.retry')}
              </Button>
            </p>
          </div>
        ) : (
          <Results d={query.data} f={f} />
        )}
      </div>
      <p className="visually-hidden" role="status" aria-live="polite">
        {query.isSuccess ? f.t('metrics.month.loaded', { month: f.month(query.data.month) }) : ''}
      </p>
    </section>
  );
}
