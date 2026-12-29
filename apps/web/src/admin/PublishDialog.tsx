// Publication dialog of a rules draft [US-068] [FR-201] [FR-202] [NFR-022] (CL-20, CL-21, CL-29): summary of the run
// that will be published, justification (required when reference cases fail), the gate errors of the server
// (`run_required`, `engine_incompatible`, `not_verified` per rule) and the confirmation.
import { PublishRequestSchema, type RunSummary } from '@truffe-pet-health/shared/api/rules';
import { RULES_LIMITS } from '@truffe-pet-health/shared/rules/limits';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useUserFormat } from '../account/useUserFormat.ts';
import { ApiClientError } from '../api/client.ts';
import { Alert, Button, Dialog, TextAreaWithCounter } from '../components/ui/index.ts';
import '../styles/admin-governance.css';
import {
  rulesDraftConflict,
  rulesErrorReason,
  usePublishRulesDraft,
  type RulesVersionView,
} from './api-rules.ts';
import { reasonKey } from './rules-editor-model.ts';

export interface PublishDialogProps {
  open: boolean;
  onClose: () => void;
  view: RulesVersionView;
  /** The latest run on the current content. */
  run: RunSummary;
  onPublished: (view: RulesVersionView) => void;
  /** Called when the server says the run is no longer publishable: closes the dialog and runs again. */
  onRunAgain: () => void;
}

interface Failure {
  message: string;
  rules: { rule: string; message: string }[];
  runAgain: boolean;
}

export function PublishDialog({
  open,
  onClose,
  view,
  run,
  onPublished,
  onRunAgain,
}: PublishDialogProps): ReactElement {
  const { t } = useTranslation(['rules', 'errors', 'feedback']);
  const format = useUserFormat();
  const publish = usePublishRulesDraft();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [justification, setJustification] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [failure, setFailure] = useState<Failure | undefined>();
  const needsJustification = run.failed > 0;

  function describe(error: unknown): Failure {
    const none = { rules: [], runAgain: false };
    if (!(error instanceof ApiClientError))
      return { ...none, message: t('rules:admin.publish.failed') };
    if (rulesDraftConflict(error))
      return { ...none, message: t('rules:admin.editor.error.conflict') };
    const reason = rulesErrorReason(error);
    if (reason) {
      return {
        message: t(`errors:reason.${reasonKey(reason)}`, {
          defaultValue: t('rules:admin.publish.failed'),
        }),
        rules: [],
        runAgain: reason === 'run_required' || reason === 'engine_incompatible',
      };
    }
    const issues = error.details?.issues;
    if (error.status === 400 && Array.isArray(issues)) {
      const rules: Failure['rules'] = [];
      let justificationMissing = false;
      for (const item of issues as { path?: unknown[]; code?: string }[]) {
        if (item.code === 'justification_required') justificationMissing = true;
        if (item.code === 'not_verified') {
          const rule = (item.path ?? [])
            .map(String)
            .find((s) => (RULE_CODES as readonly string[]).includes(s));
          rules.push({ rule: rule ?? '', message: t('errors:issue.not_verified') });
        }
      }
      if (justificationMissing) setFieldError(t('rules:admin.publish.justificationError'));
      if (rules.length > 0) {
        return { message: t('rules:admin.publish.notVerified'), rules, runAgain: false };
      }
      if (justificationMissing)
        return { ...none, message: t('rules:admin.publish.justificationError') };
    }
    return { ...none, message: t('rules:admin.publish.failed') };
  }

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    publish.reset();
    setFailure(undefined);
    setFieldError(undefined);
    const text = justification.trim();
    const parsed = PublishRequestSchema.safeParse({
      runId: run.runId,
      ...(needsJustification ? { justification: text } : {}),
    });
    if (!parsed.success || (needsJustification && text === '')) {
      setFieldError(t('rules:admin.publish.justificationError'));
      areaRef.current?.focus();
      return;
    }
    publish.mutate(
      { version: view.version, rowVersion: view.rowVersion, body: parsed.data },
      {
        onSuccess: onPublished,
        onError: (error) => setFailure(describe(error)),
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={publish.isPending}
      initialFocusRef={areaRef}
      title={t('rules:admin.publish.title', { version: view.version })}
      description={t('rules:admin.publish.effectiveNotice', {
        date: format.formatDate(view.content.effectiveFrom),
      })}
    >
      <form className="admin-ai__form" onSubmit={onSubmit} noValidate>
        <p>
          {t('rules:admin.publish.summary', {
            date: format.formatDateTime(run.runAt),
            passed: run.passed,
            failed: run.failed,
            differs: run.differs,
          })}
        </p>
        {needsJustification ? (
          <>
            <Alert tone="warning">{t('rules:admin.publish.failuresNotice')}</Alert>
            <TextAreaWithCounter
              ref={areaRef}
              label={t('rules:admin.publish.justification')}
              hint={t('rules:admin.publish.justificationHint')}
              value={justification}
              onChange={setJustification}
              limit={RULES_LIMITS.justificationMax}
              rows={4}
              formatCounter={(count, limit) => t('feedback:dialog.counter', { count, max: limit })}
              overLimitMessage={t('feedback:dialog.limit', { max: RULES_LIMITS.justificationMax })}
              {...(fieldError ? { error: fieldError } : {})}
            />
          </>
        ) : null}
        <div aria-live="assertive">
          {failure ? (
            <Alert tone="danger">
              {failure.message}
              {failure.rules.length > 0 ? (
                <ul>
                  {failure.rules.map((r, i) => (
                    <li key={`${r.rule}-${i}`}>
                      {t('rules:admin.publish.notVerifiedRule', {
                        rule: r.rule,
                        message: r.message,
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Alert>
          ) : null}
        </div>
        <div className="admin-ai__actions">
          <Button
            type="submit"
            loading={publish.isPending}
            loadingLabel={t('rules:admin.publish.submit')}
          >
            {t('rules:admin.publish.submit')}
          </Button>
          {failure?.runAgain ? (
            <Button variant="secondary" onClick={onRunAgain}>
              {t('rules:admin.publish.runAgain')}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={onClose} disabled={publish.isPending}>
            {t('rules:admin.publish.cancel')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
