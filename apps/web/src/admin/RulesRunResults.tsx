// Reference-case run of a rules draft [US-068] [FR-201] [FR-202] [NFR-022] (CL-20, CL-21, CL-29): counts, filters
// (all / failed / differs), expected versus actual per case with `DiffBadge`, and the panel that runs the cases and
// opens the publication dialog. Only the latest run on the current content (and the current engine) can be published.
import type { RunResult } from '@truffe-pet-health/shared/api/rules';
import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { Alert, Button, DiffBadge, FilterChips, type DiffResult } from '../components/ui/index.ts';
import '../styles/admin-governance.css';
import {
  rulesErrorReason,
  useRulesOverview,
  useRunRules,
  type RulesVersionView,
} from './api-rules.ts';
import { reasonKey } from './rules-editor-model.ts';
import { PublishDialog } from './PublishDialog.tsx';

type Filter = 'all' | 'failed' | 'differs';

const show = (value: unknown): string => (value === undefined ? '–' : JSON.stringify(value));

export function RulesRunResults({ run }: { run: RunResult }): ReactElement {
  const { t } = useTranslation('rules');
  const format = useUserFormat();
  const [filter, setFilter] = useState<Filter>('all');
  const cases = run.results.filter((c) =>
    filter === 'failed' ? c.status === 'failed' : filter === 'differs' ? c.differs : true,
  );
  return (
    <section aria-labelledby="run-results" className="admin-ai__section">
      <h3 id="run-results">{t('admin.run.cases')}</h3>
      <p>
        {t('admin.run.counts', {
          total: run.total,
          passed: run.passed,
          failed: run.failed,
          differs: run.differs,
        })}
      </p>
      <p className="admin-ai__note">
        {t('admin.run.runAt', { date: format.formatDateTime(run.runAt) })}
        {run.comparedWith ? ` · ${t('admin.run.comparedWith', { version: run.comparedWith })}` : ''}
      </p>
      {run.failed === 0 ? <Alert tone="success">{t('admin.run.allPassed')}</Alert> : null}
      <FilterChips<Filter>
        label={t('admin.run.filter.label')}
        options={[
          { value: 'all', label: t('admin.run.filter.all') },
          { value: 'failed', label: t('admin.run.filter.failed') },
          { value: 'differs', label: t('admin.run.filter.differs') },
        ]}
        selected={[filter]}
        onToggle={setFilter}
      />
      {cases.length === 0 ? (
        <p>{t('admin.run.none')}</p>
      ) : (
        <ul className="admin-rules__cases" aria-label={t('admin.run.cases')}>
          {cases.map((c) => {
            const results: DiffResult[] = [];
            if (c.status === 'failed') results.push('failed');
            if (c.differs) results.push('differs');
            if (results.length === 0) results.push('passed');
            return (
              <li key={c.caseId} className="admin-rules__case">
                <p>
                  <strong>{c.title}</strong> <code>{c.caseId}</code>{' '}
                  {results.map((r) => (
                    <DiffBadge key={r} result={r} label={t(`admin.run.badge.${r}`)} />
                  ))}
                </p>
                {c.status === 'failed' || c.differs ? (
                  <dl>
                    <dt>{t('admin.run.expected')}</dt>
                    <dd>
                      <code>{show(c.expected)}</code>
                    </dd>
                    <dt>{t('admin.run.actual')}</dt>
                    <dd>
                      <code>{show(c.actual)}</code>
                    </dd>
                  </dl>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export interface RulesRunPanelProps {
  /** Latest cached view of the draft (run summary and checksum come from the server). */
  view: RulesVersionView;
  /** The form holds changes that are not saved: the run no longer matches what would be published. */
  unsaved: boolean;
  onPublished: (view: RulesVersionView) => void;
}

export function RulesRunPanel({ view, unsaved, onPublished }: RulesRunPanelProps): ReactElement {
  const { t } = useTranslation(['rules', 'errors']);
  const format = useUserFormat();
  const runRules = useRunRules();
  const overview = useRulesOverview();
  const [run, setRun] = useState<RunResult | undefined>();
  const [publishing, setPublishing] = useState(false);

  const latest = view.latestRun;
  const onContent =
    latest !== undefined &&
    (view.contentSha256 === undefined || latest.contentSha256 === view.contentSha256);
  const engineChanged =
    run !== undefined &&
    run.runId === latest?.runId &&
    overview.data !== undefined &&
    run.engineVersion !== overview.data.engine.version;
  const publishable = onContent && !unsaved && !engineChanged;
  const detail = run?.runId === latest?.runId ? run : undefined;

  // 409 `engine_incompatible` (SC-M1): the version needs a software update, so there is nothing to retry.
  const runReason = runRules.isError ? rulesErrorReason(runRules.error) : undefined;
  const runErrorText =
    runReason === 'engine_incompatible'
      ? t(`errors:reason.${reasonKey(runReason)}`, { defaultValue: t('admin.run.error') })
      : t('admin.run.error');

  function start(): void {
    runRules.mutate({ version: view.version }, { onSuccess: setRun });
  }

  const hint = unsaved
    ? t('admin.publish.unsaved')
    : latest === undefined
      ? t('admin.publish.needRun')
      : !onContent
        ? t('admin.run.stale')
        : engineChanged
          ? t('admin.run.engineChanged')
          : null;

  return (
    <section aria-labelledby="run-title" className="admin-ai__section">
      <h2 id="run-title">{t('admin.run.title')}</h2>
      <div className="admin-ai__actions">
        <Button
          variant="secondary"
          onClick={start}
          loading={runRules.isPending}
          loadingLabel={t('admin.run.running')}
        >
          {t('admin.run.start')}
        </Button>
      </div>
      <div aria-live="polite">
        {runRules.isError ? <Alert tone="danger">{runErrorText}</Alert> : null}
      </div>
      {latest !== undefined ? (
        <p>
          {t('admin.run.latest', {
            passed: latest.passed,
            failed: latest.failed,
            differs: latest.differs,
          })}{' '}
          <span className="admin-ai__note">
            {t('admin.run.runAt', { date: format.formatDateTime(latest.runAt) })}
          </span>
        </p>
      ) : (
        <p>{t('admin.overview.draft.noRun')}</p>
      )}
      {detail ? <RulesRunResults run={detail} /> : null}
      {hint ? <p className="admin-ai__note">{hint}</p> : null}
      <p>
        <Button disabled={!publishable} onClick={() => setPublishing(true)}>
          {t('admin.publish.open')}
        </Button>
      </p>
      {publishable && latest !== undefined ? (
        <PublishDialog
          open={publishing}
          onClose={() => setPublishing(false)}
          view={view}
          run={latest}
          onPublished={(published) => {
            setPublishing(false);
            onPublished(published);
          }}
          onRunAgain={() => {
            setPublishing(false);
            start();
          }}
        />
      ) : null}
    </section>
  );
}
