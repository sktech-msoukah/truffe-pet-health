// Back office "AI configuration" [US-067] [FR-196] [FR-197] [FR-198] [NFR-022] (CL-27): models and their benchmark
// approval, settings per model, quota, spend cap, file limits, spend gauge, reason, save with `If-Match` and the 002
// conflict dialog, history of the last 20 changes. A model is approved by a repository change, never from this page.
import { AI_CONFIG_BOUNDS } from '@truffe-pet-health/shared/ai/config';
import { createAiConfigUpdateSchema } from '@truffe-pet-health/shared/api/ai-config';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat, type UserFormat } from '../account/useUserFormat.ts';
import { PageHeading } from '../app/PageHeading.tsx';
import {
  Alert,
  Button,
  DataTable,
  Dialog,
  Skeleton,
  TextAreaWithCounter,
  TextField,
  UsageGauge,
  type DataTableColumn,
} from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';
import '../styles/admin-governance.css';
import {
  aiConfigConflict,
  useAiConfig,
  useSaveAiConfig,
  type AiConfigUpdate,
  type AiConfigView,
} from './api-ai.ts';

type Model = AiConfigView['models'][number];
type HistoryEntry = AiConfigView['history'][number];
const B = AI_CONFIG_BOUNDS;
type SettingKey = 'maxOutputTokens' | 'temperature' | 'timeoutSeconds';

interface Draft {
  activeModelId: string;
  settings: Record<string, Record<SettingKey, string>>;
  quota: string;
  spendCap: string;
  maxFiles: string;
  maxPages: string;
  reason: string;
}

interface FieldError {
  message: string;
}

const settingField = (modelId: string, key: SettingKey): string => `setting:${modelId}:${key}`;

function toDraft(view: AiConfigView): Draft {
  const settings: Draft['settings'] = {};
  for (const model of view.models) {
    settings[model.modelId] = {
      maxOutputTokens: String(model.settings.maxOutputTokens),
      temperature: String(model.settings.temperature),
      timeoutSeconds: String(model.settings.timeoutSeconds),
    };
  }
  return {
    activeModelId: view.activeModelId,
    settings,
    quota: String(view.monthlyImportQuota),
    spendCap: String(view.spendCapUsd),
    maxFiles: String(view.fileLimits.maxFiles),
    maxPages: String(view.fileLimits.maxPages),
    reason: '',
  };
}

/** `Number('')` is 0: an empty field must fail the schema, so it becomes NaN. */
const num = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

function toBody(draft: Draft): AiConfigUpdate {
  const modelSettings: AiConfigUpdate['modelSettings'] = {};
  for (const [modelId, values] of Object.entries(draft.settings)) {
    modelSettings[modelId] = {
      maxOutputTokens: num(values.maxOutputTokens),
      temperature: num(values.temperature),
      timeoutSeconds: num(values.timeoutSeconds),
    };
  }
  return {
    activeModelId: draft.activeModelId,
    modelSettings,
    monthlyImportQuota: num(draft.quota),
    spendCapUsd: num(draft.spendCap),
    fileLimits: { maxFiles: num(draft.maxFiles), maxPages: num(draft.maxPages) },
    reason: draft.reason,
  };
}

function isUnchanged(view: AiConfigView, draft: Draft): boolean {
  const base = toDraft(view);
  return (
    draft.activeModelId === base.activeModelId &&
    JSON.stringify(draft.settings) === JSON.stringify(base.settings) &&
    num(draft.quota) === num(base.quota) &&
    num(draft.spendCap) === num(base.spendCap) &&
    num(draft.maxFiles) === num(base.maxFiles) &&
    num(draft.maxPages) === num(base.maxPages)
  );
}

/** Schema issue path to the field it belongs to. */
function fieldOf(path: readonly PropertyKey[]): string {
  const [head, second, third] = path.map(String);
  if (head === 'modelSettings' && second && third) return settingField(second, third as SettingKey);
  if (head === 'monthlyImportQuota') return 'quota';
  if (head === 'spendCapUsd') return 'spendCap';
  if (head === 'fileLimits') return second === 'maxPages' ? 'maxPages' : 'maxFiles';
  return head ?? 'form';
}

function Benchmark({ model, format }: { model: Model; format: UserFormat }): ReactElement {
  const { t } = useTranslation('admin');
  if (!model.approval) {
    return (
      <span>
        {model.isDeployDefault === true ? t('aiConfig.models.notBenchmarked') : null}
        {model.isDeployDefault === true ? ' ' : null}
        {t('aiConfig.models.notApproved')}
      </span>
    );
  }
  return (
    <span>
      {t('aiConfig.models.benchmark', {
        reportRef: model.approval.reportRef,
        date: format.formatDate(model.approval.passedOn),
      })}
      {model.approval.synthetic ? (
        <>
          {' '}
          <em>{t('aiConfig.models.synthetic')}</em>
        </>
      ) : null}
    </span>
  );
}

function ConflictDialog({ open, onReload }: { open: boolean; onReload: () => void }): ReactElement {
  const { t } = useTranslation('admin');
  return (
    <Dialog
      open={open}
      onClose={onReload}
      title={t('aiConfig.conflict.title')}
      description={t('aiConfig.conflict.body')}
      actions={<Button onClick={onReload}>{t('aiConfig.conflict.reload')}</Button>}
    />
  );
}

function NumField({
  id,
  label,
  value,
  onChange,
  min,
  max,
  step,
  hint,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  step: number;
  hint?: string;
  error: string | undefined;
}): ReactElement {
  const { t } = useTranslation('admin');
  return (
    <TextField
      id={id}
      type="number"
      inputMode="decimal"
      label={label}
      hint={hint ?? t('aiConfig.limits.bounds', { min, max })}
      min={min}
      max={max}
      step={step}
      value={value}
      error={error}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function AiConfigForm({
  view,
  onSaved,
  onConflict,
}: {
  view: AiConfigView;
  onSaved: (view: AiConfigView) => void;
  onConflict: () => void;
}): ReactElement {
  const { t } = useTranslation(['admin', 'errors', 'feedback']);
  const format = useUserFormat();
  const save = useSaveAiConfig();
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(view));
  const [errors, setErrors] = useState<Record<string, FieldError>>({});
  const [focusSignal, setFocusSignal] = useState(0);
  const [info, setInfo] = useState<'noChanges' | null>(null);

  useEffect(() => {
    if (focusSignal === 0) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusSignal]);

  const patch = (change: Partial<Draft>): void => {
    setDraft((d) => ({ ...d, ...change }));
    setInfo(null);
  };
  const setSetting = (modelId: string, key: SettingKey, value: string): void => {
    setDraft((d) => ({
      ...d,
      settings: { ...d.settings, [modelId]: { ...d.settings[modelId]!, [key]: value } },
    }));
    setInfo(null);
  };

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    save.reset();
    const body = toBody(draft);
    const parsed = createAiConfigUpdateSchema({
      spendCapMaxUsd: view.bounds.spendCapMaxUsd,
    }).safeParse(body);
    const found: Record<string, FieldError> = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = fieldOf(issue.path);
        if (found[field]) continue;
        const reasonIssue = field === 'reason';
        found[field] = {
          message: reasonIssue
            ? t('admin:aiConfig.reason.required')
            : field === 'spendCap'
              ? t('admin:aiConfig.limits.spendCapHint', {
                  max: format.formatNumber(view.bounds.spendCapMaxUsd, {
                    style: 'currency',
                    currency: 'USD',
                  }),
                })
              : t('errors:issue.out_of_bounds'),
        };
      }
    }
    if (Object.keys(found).length === 0 && isUnchanged(view, draft)) {
      setErrors({});
      setInfo('noChanges');
      return;
    }
    setErrors(found);
    if (!parsed.success) {
      setFocusSignal((n) => n + 1);
      return;
    }
    save.mutate(
      { version: view.version, body: parsed.data },
      {
        onSuccess: (saved) => {
          onSaved(saved);
        },
        onError: (error) => {
          if (aiConfigConflict(error)) onConflict();
        },
      },
    );
  }

  const spent = format.formatNumber(view.spend.spentUsd, { style: 'currency', currency: 'USD' });
  const cap = format.formatNumber(view.spendCapUsd, { style: 'currency', currency: 'USD' });
  const capText = t('admin:aiConfig.spend.summary', {
    spent,
    cap,
    percent: view.spend.percentOfCap / 100,
  });

  const modelColumns: DataTableColumn<Model>[] = [
    {
      key: 'active',
      header: t('admin:aiConfig.models.columns.active'),
      cell: (m) => (
        <input
          type="radio"
          className="admin-ai__radio"
          name="activeModelId"
          value={m.modelId}
          checked={draft.activeModelId === m.modelId}
          disabled={m.approval === null}
          aria-label={t('admin:aiConfig.models.activeLabel', { model: m.label })}
          onChange={() => patch({ activeModelId: m.modelId })}
        />
      ),
    },
    { key: 'label', header: t('admin:aiConfig.models.columns.label'), cell: (m) => m.label },
    {
      key: 'id',
      header: t('admin:aiConfig.models.columns.id'),
      cell: (m) => <code>{m.modelId}</code>,
    },
    {
      key: 'in',
      header: t('admin:aiConfig.models.columns.priceInput'),
      cell: (m) =>
        format.formatNumber(m.pricesUsdPer1M.input, { style: 'currency', currency: 'USD' }),
    },
    {
      key: 'out',
      header: t('admin:aiConfig.models.columns.priceOutput'),
      cell: (m) =>
        format.formatNumber(m.pricesUsdPer1M.output, { style: 'currency', currency: 'USD' }),
    },
    {
      key: 'benchmark',
      header: t('admin:aiConfig.models.columns.benchmark'),
      cell: (m) => <Benchmark model={m} format={format} />,
    },
  ];

  const historyColumns: DataTableColumn<HistoryEntry>[] = [
    {
      key: 'date',
      header: t('admin:aiConfig.history.columns.date'),
      cell: (h) => format.formatDateTime(h.changedAt),
    },
    {
      key: 'admin',
      header: t('admin:aiConfig.history.columns.admin'),
      cell: (h) => <code>{h.by}</code>,
    },
    {
      key: 'changed',
      header: t('admin:aiConfig.history.columns.changed'),
      cell: (h) =>
        h.changed
          .map((key) =>
            t(`admin:aiConfig.history.keys.${key === 'spendCapUsd' ? 'spendCap' : key}`),
          )
          .join(', '),
    },
    {
      key: 'reason',
      header: t('admin:aiConfig.history.columns.reason'),
      cell: (h) => <span translate="no">{h.reason}</span>,
    },
  ];

  const warnings = view.warnings ?? [];
  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="admin-ai__form">
      {warnings.map((w) => (
        <Alert key={w} tone="warning">
          {w === 'active_model_not_deployed'
            ? t('admin:aiConfig.warnings.activeModelInvalid')
            : t('admin:aiConfig.warnings.defaultModel')}
        </Alert>
      ))}

      <section aria-labelledby="ai-spend-title" className="admin-ai__section">
        <h2 id="ai-spend-title">{t('admin:aiConfig.spend.title')}</h2>
        <UsageGauge
          label={t('admin:aiConfig.spend.gauge')}
          value={view.spend.spentUsd}
          max={view.spendCapUsd}
          valueText={capText}
          warningText={t('admin:aiConfig.spend.warning')}
          fullText={
            view.spendCapUsd === 0
              ? t('admin:aiConfig.spend.pausedNoDate')
              : t('admin:aiConfig.spend.paused')
          }
        />
        <p>
          {view.spend.aiPaused
            ? view.spendCapUsd === 0
              ? t('admin:aiConfig.spend.pausedNoDate')
              : t('admin:aiConfig.spend.paused')
            : t('admin:aiConfig.spend.running')}
        </p>
      </section>

      <section aria-labelledby="ai-models-title" className="admin-ai__section">
        <h2 id="ai-models-title">{t('admin:aiConfig.models.title')}</h2>
        <DataTable
          caption={t('admin:aiConfig.models.caption')}
          columns={modelColumns}
          rows={view.models}
          rowKey={(m) => m.modelId}
        />
        <p className="admin-ai__note">{t('admin:aiConfig.models.approvalNote')}</p>
        {view.models.map((m) => (
          <fieldset key={m.modelId} className="admin-ai__fieldset">
            <legend>{t('admin:aiConfig.settings.title', { model: m.label })}</legend>
            <NumField
              id={settingField(m.modelId, 'maxOutputTokens')}
              label={t('admin:aiConfig.settings.maxOutputTokens')}
              value={draft.settings[m.modelId]!.maxOutputTokens}
              onChange={(v) => setSetting(m.modelId, 'maxOutputTokens', v)}
              min={B.maxOutputTokens.min}
              max={B.maxOutputTokens.max}
              step={1}
              error={errors[settingField(m.modelId, 'maxOutputTokens')]?.message}
            />
            <NumField
              id={settingField(m.modelId, 'temperature')}
              label={t('admin:aiConfig.settings.temperature')}
              value={draft.settings[m.modelId]!.temperature}
              onChange={(v) => setSetting(m.modelId, 'temperature', v)}
              min={B.temperature.min}
              max={B.temperature.max}
              step={0.1}
              error={errors[settingField(m.modelId, 'temperature')]?.message}
            />
            <NumField
              id={settingField(m.modelId, 'timeoutSeconds')}
              label={t('admin:aiConfig.settings.timeoutSeconds')}
              value={draft.settings[m.modelId]!.timeoutSeconds}
              onChange={(v) => setSetting(m.modelId, 'timeoutSeconds', v)}
              min={B.timeoutSeconds.min}
              max={B.timeoutSeconds.max}
              step={1}
              error={errors[settingField(m.modelId, 'timeoutSeconds')]?.message}
            />
          </fieldset>
        ))}
      </section>

      <section aria-labelledby="ai-limits-title" className="admin-ai__section">
        <h2 id="ai-limits-title">{t('admin:aiConfig.limits.title')}</h2>
        <NumField
          id={'quota'}
          label={t('admin:aiConfig.limits.monthlyImportQuota')}
          value={draft.quota}
          onChange={(v) => patch({ quota: v })}
          min={B.monthlyImportQuota.min}
          max={B.monthlyImportQuota.max}
          step={1}
          error={errors.quota?.message}
        />
        <NumField
          id={'spendCap'}
          label={t('admin:aiConfig.limits.spendCapUsd')}
          value={draft.spendCap}
          onChange={(v) => patch({ spendCap: v })}
          min={0}
          max={view.bounds.spendCapMaxUsd}
          step={0.01}
          hint={t('admin:aiConfig.limits.spendCapHint', {
            max: format.formatNumber(view.bounds.spendCapMaxUsd, {
              style: 'currency',
              currency: 'USD',
            }),
          })}
          error={errors.spendCap?.message}
        />
        <NumField
          id={'maxFiles'}
          label={t('admin:aiConfig.limits.maxFiles')}
          value={draft.maxFiles}
          onChange={(v) => patch({ maxFiles: v })}
          min={B.maxFiles.min}
          max={B.maxFiles.max}
          step={1}
          error={errors.maxFiles?.message}
        />
        <NumField
          id={'maxPages'}
          label={t('admin:aiConfig.limits.maxPages')}
          value={draft.maxPages}
          onChange={(v) => patch({ maxPages: v })}
          min={B.maxPages.min}
          max={B.maxPages.max}
          step={1}
          error={errors.maxPages?.message}
        />
      </section>

      <TextAreaWithCounter
        id="reason"
        label={t('admin:aiConfig.reason.label')}
        hint={t('admin:aiConfig.reason.hint')}
        value={draft.reason}
        onChange={(reason) => patch({ reason })}
        limit={B.reasonMax}
        rows={3}
        formatCounter={(count, limit) => t('feedback:dialog.counter', { count, max: limit })}
        overLimitMessage={t('feedback:dialog.limit', { max: B.reasonMax })}
        error={errors.reason?.message}
        aria-required="true"
      />

      <div className="admin-ai__actions">
        <Button type="submit" loading={save.isPending} loadingLabel={t('admin:aiConfig.saving')}>
          {t('admin:aiConfig.save')}
        </Button>
      </div>
      <div aria-live="polite" className="admin-ai__status">
        {info === 'noChanges' ? <Alert tone="info">{t('admin:aiConfig.noChanges')}</Alert> : null}
        {save.isError && !aiConfigConflict(save.error) ? (
          <Alert tone="danger">
            {t('admin:aiConfig.saveFailed')} {errorText(t, save.error)}
          </Alert>
        ) : null}
      </div>

      <section aria-labelledby="ai-history-title" className="admin-ai__section">
        <h2 id="ai-history-title">{t('admin:aiConfig.history.title')}</h2>
        <DataTable
          caption={t('admin:aiConfig.history.caption')}
          columns={historyColumns}
          rows={view.history}
          rowKey={(h) => `${String(h.toVersion)}-${h.changedAt}`}
          emptyMessage={t('admin:aiConfig.history.empty')}
        />
      </section>
    </form>
  );
}

export function AiConfigPage(): ReactElement {
  const { t } = useTranslation('admin');
  const query = useAiConfig();
  const [base, setBase] = useState<AiConfigView | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  // The form edits the snapshot it was loaded from: a 409 refreshes the cache but not what the admin is editing.
  if (base === null && query.data) setBase(query.data);
  const shown = base;

  function reload(): void {
    setBase(query.data ?? null);
    setConflict(false);
    setSaved(false);
  }

  return (
    <section className="page admin-ai">
      <PageHeading>{t('aiConfig.title')}</PageHeading>
      <p>{t('aiConfig.intro')}</p>
      <div aria-live="polite">
        {saved ? <Alert tone="success">{t('aiConfig.saved')}</Alert> : null}
      </div>
      {query.isPending ? (
        <Skeleton size="card" label={t('aiConfig.loading')} />
      ) : query.isError || !shown ? (
        <>
          <Alert tone="danger">{t('aiConfig.error')}</Alert>
          <p>
            <Button variant="secondary" onClick={() => void query.refetch()}>
              {t('aiConfig.retry')}
            </Button>
          </p>
        </>
      ) : (
        <>
          <AiConfigForm
            key={shown.version}
            view={shown}
            onSaved={(view) => {
              setBase(view);
              setSaved(true);
            }}
            onConflict={() => {
              setSaved(false);
              setConflict(true);
            }}
          />
          <ConflictDialog open={conflict} onReload={reload} />
        </>
      )}
    </section>
  );
}
