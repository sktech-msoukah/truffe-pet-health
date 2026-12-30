// Back office "Rules" overview [US-068] [US-069] [FR-202] [FR-203] [FR-205] [NFR-022] (CL-16, CL-29): version in force,
// scheduled versions, history (with failing-case flag), the draft card with its latest run, the staleness lists
// (6 and 12 months), the engine version, the link to the 008 inbox filtered on "Rule error" and "Create a draft".
// Extension points: the draft card links to `rulesDraftPath` (T030 editor, T031 run and publish).
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useUserFormat } from '../account/useUserFormat.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DataTable,
  Skeleton,
  type DataTableColumn,
} from '../components/ui/index.ts';
import '../styles/admin-governance.css';
import '../styles/rules.css';
import {
  rulesErrorReason,
  useCreateRulesDraft,
  useRulesOverview,
  type RulesOverview as Overview,
} from './api-rules.ts';
import { RULE_ERRORS_INBOX_PATH, rulesDraftPath, rulesVersionPath } from './rules-paths.ts';

type Summary = Overview['versions'][number];
type Stale = Overview['staleness']['sixMonths'][number];

function StaleList({
  title,
  items,
  id,
}: {
  title: string;
  items: readonly Stale[];
  id: string;
}): ReactElement {
  const { t } = useTranslation('rules');
  const format = useUserFormat();
  return (
    <section aria-labelledby={id} className="admin-ai__section">
      <h3 id={id}>{title}</h3>
      {items.length === 0 ? (
        <p>{t('admin.overview.staleness.none')}</p>
      ) : (
        <ul>
          {items.map((item) => {
            const rule = `${item.ruleCode} · ${t(`ruleLabel.${item.ruleCode}`)}`;
            return (
              <li key={item.ruleCode}>
                {item.lastVerifiedOn
                  ? t('admin.overview.staleness.lastVerified', {
                      rule,
                      date: format.formatDate(item.lastVerifiedOn),
                    })
                  : t('admin.overview.staleness.never', { rule })}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function RulesOverview(): ReactElement {
  const { t } = useTranslation(['rules', 'errors']);
  const format = useUserFormat();
  const navigate = useNavigate();
  const overview = useRulesOverview();
  const create = useCreateRulesDraft();
  const [existing, setExisting] = useState<string | null>(null);

  if (overview.isPending) {
    return (
      <section className="page">
        <PageHeading>{t('rules:admin.overview.title')}</PageHeading>
        <Skeleton size="list" label={t('rules:admin.overview.loading')} />
      </section>
    );
  }
  if (overview.isError) {
    return (
      <section className="page">
        <PageHeading>{t('rules:admin.overview.title')}</PageHeading>
        <Alert tone="danger">{t('rules:admin.overview.error')}</Alert>
        <p>
          <Button variant="secondary" onClick={() => void overview.refetch()}>
            {t('rules:admin.overview.retry')}
          </Button>
        </p>
      </section>
    );
  }

  const data = overview.data;
  const inForce = data.versions.find((v) => v.state === 'in_force');
  const scheduled = data.versions.filter((v) => v.state === 'scheduled');
  const draft = data.draft;

  const onCreate = (): void => {
    setExisting(null);
    create.mutate(undefined, {
      onSuccess: (view) => void navigate(rulesDraftPath(view.version)),
      onError: (error) => {
        if (rulesErrorReason(error) === 'draft_exists') setExisting(data.draft?.version ?? '');
      },
    });
  };

  const versionLink = (v: Summary): ReactElement => (
    <Link to={rulesVersionPath(v.version)}>{v.version}</Link>
  );
  const columns: DataTableColumn<Summary>[] = [
    {
      key: 'version',
      header: t('rules:admin.overview.columns.version'),
      rowHeader: true,
      cell: versionLink,
    },
    {
      key: 'effective',
      header: t('rules:admin.overview.columns.effective'),
      cell: (v) => format.formatDate(v.effectiveFrom),
    },
    {
      key: 'published',
      header: t('rules:admin.overview.columns.published'),
      cell: (v) =>
        t('rules:admin.overview.publishedBy', {
          date: format.formatDate(v.publishedAt),
          name: v.publishedByName,
        }),
    },
    {
      key: 'state',
      header: t('rules:admin.overview.columns.state'),
      cell: (v) => (
        <>
          {t(`rules:admin.overview.state.${v.state}`)}
          {v.withFailures ? (
            <>
              {' '}
              <strong>{t('rules:admin.overview.withFailures')}</strong>
            </>
          ) : null}
        </>
      ),
    },
  ];

  return (
    <section className="page admin-ai__section">
      <PageHeading>{t('rules:admin.overview.title')}</PageHeading>
      <p className="admin-ai__note">
        {t('rules:admin.overview.engine', { version: data.engine.version })}
      </p>

      <section aria-labelledby="rules-in-force" className="admin-ai__section">
        <h2 id="rules-in-force">{t('rules:admin.overview.inForce')}</h2>
        {inForce ? (
          <p>
            {versionLink(inForce)} ·{' '}
            {t('rules:admin.overview.effectiveFrom', {
              date: format.formatDate(inForce.effectiveFrom),
            })}
            {' · '}
            {t('rules:admin.overview.publishedBy', {
              date: format.formatDate(inForce.publishedAt),
              name: inForce.publishedByName,
            })}
          </p>
        ) : (
          <p>{t('rules:admin.overview.noneInForce')}</p>
        )}
      </section>

      <section aria-labelledby="rules-scheduled" className="admin-ai__section">
        <h2 id="rules-scheduled">{t('rules:admin.overview.scheduled')}</h2>
        {scheduled.length === 0 ? (
          <p>{t('rules:admin.overview.noneScheduled')}</p>
        ) : (
          <ul>
            {scheduled.map((v) => (
              <li key={v.version}>
                {versionLink(v)} ·{' '}
                {t('rules:admin.overview.effectiveFrom', {
                  date: format.formatDate(v.effectiveFrom),
                })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="rules-draft" className="admin-ai__section">
        <h2 id="rules-draft">{t('rules:admin.overview.draft.title')}</h2>
        {draft ? (
          <>
            <p>
              <strong>{draft.version}</strong> ·{' '}
              {t('rules:admin.overview.draft.basedOn', { version: draft.basedOn })}
            </p>
            <p>
              {t('rules:admin.overview.draft.updated', {
                date: format.formatDate(draft.updatedAt),
                name: draft.updatedByName,
              })}
            </p>
            <p>
              {draft.latestRun
                ? t('rules:admin.overview.draft.latestRun', {
                    passed: draft.latestRun.passed,
                    failed: draft.latestRun.failed,
                  })
                : t('rules:admin.overview.draft.noRun')}
            </p>
            <p>
              <Link className="rules-target" to={rulesDraftPath(draft.version)}>
                {t('rules:admin.overview.draft.open')}
              </Link>
            </p>
          </>
        ) : (
          <>
            <p>{t('rules:admin.overview.draft.none')}</p>
            <p>
              <Button
                onClick={onCreate}
                loading={create.isPending}
                loadingLabel={t('rules:admin.overview.draft.create')}
              >
                {t('rules:admin.overview.draft.create')}
              </Button>
            </p>
          </>
        )}
        {existing !== null ? (
          <Alert tone="warning">
            {t('rules:admin.overview.draft.exists', { version: existing })}
          </Alert>
        ) : create.isError ? (
          <Alert tone="danger">{t('errors:unknown')}</Alert>
        ) : null}
      </section>

      <section aria-labelledby="rules-stale" className="admin-ai__section">
        <h2 id="rules-stale">{t('rules:admin.overview.staleness.title')}</h2>
        <StaleList
          id="rules-stale-6"
          title={t('rules:admin.overview.staleness.sixMonths')}
          items={data.staleness.sixMonths}
        />
        <StaleList
          id="rules-stale-12"
          title={t('rules:admin.overview.staleness.twelveMonths')}
          items={data.staleness.twelveMonths}
        />
      </section>

      <section aria-labelledby="rules-history" className="admin-ai__section">
        <h2 id="rules-history">{t('rules:admin.overview.history')}</h2>
        <DataTable
          caption={t('rules:admin.overview.history')}
          columns={columns}
          rows={data.versions}
          rowKey={(v) => v.version}
          emptyMessage={t('rules:admin.overview.noneInForce')}
        />
      </section>

      <p>
        <Link className="rules-target" to={RULE_ERRORS_INBOX_PATH}>
          {t('rules:admin.overview.ruleErrors')}
        </Link>
      </p>
    </section>
  );
}
