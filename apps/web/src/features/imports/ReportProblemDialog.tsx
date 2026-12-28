// "Report a problem" with one extracted field [US-072] [FR-211] [NFR-022] (CL-18): the field label (read-only), a
// description (same text rules as CL-17) and the unticked box that lets support see the source page of this field.
// The report never changes the review or the proposal.
import { FEEDBACK_LIMITS, sanitiseFeedbackText } from '@truffe-pet-health/shared/feedback/limits';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Checkbox, Dialog, TextAreaWithCounter } from '../../components/ui/index.ts';
import { codePointLength } from '../../components/ui/TextAreaWithCounter.tsx';
import { useCreateFeedback, useIdempotencyKey } from '../../feedback/api.ts';
import { feedbackErrorKey, useScreenPattern } from '../../feedback/support.ts';
import '../../styles/feedback.css';

type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface ReportProblemDialogProps {
  open: boolean;
  onClose: () => void;
  importId: string;
  proposalId: string;
  /** Wire name of the field (`batch`). */
  field: string;
  /** Translated field label, shown read-only. */
  fieldLabel: string;
}

export function ReportProblemDialog({
  open,
  onClose,
  importId,
  proposalId,
  field,
  fieldLabel,
}: ReportProblemDialogProps): ReactElement {
  const { t } = useTranslation('feedback');
  return (
    <Dialog open={open} onClose={onClose} title={t('report.title')}>
      <ReportForm
        onClose={onClose}
        importId={importId}
        proposalId={proposalId}
        field={field}
        fieldLabel={fieldLabel}
      />
    </Dialog>
  );
}

function ReportForm({
  onClose,
  importId,
  proposalId,
  field,
  fieldLabel,
}: Omit<ReportProblemDialogProps, 'open'>): ReactElement {
  const { t } = useTranslation('feedback');
  const tt = t as unknown as Translate;
  const screen = useScreenPattern();
  const key = useIdempotencyKey();
  const lastBody = useRef<string | null>(null);
  const [text, setText] = useState('');
  const [allowPage, setAllowPage] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [sent, setSent] = useState(false);
  const thanksClose = useRef<HTMLButtonElement>(null);
  const create = useCreateFeedback({
    onSuccess: () => {
      key.renew();
      lastBody.current = null;
      setSent(true);
    },
  });

  useEffect(() => {
    if (sent) thanksClose.current?.focus();
  }, [sent]);

  const over = codePointLength(text) > FEEDBACK_LIMITS.textMax;
  const textError =
    submitted && sanitiseFeedbackText(text) === '' ? t('dialog.textRequired') : null;

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    setSubmitted(true);
    if (sanitiseFeedbackText(text) === '' || over) return;
    const body = {
      category: 'extraction_problem' as const,
      text: sanitiseFeedbackText(text),
      ...(screen ? { context: { screen } } : {}),
      importRef: { importId, proposalId, field, allowPage },
    };
    // CR-08: a failed send may have been stored; a changed body needs a new key, a plain retry keeps it.
    const signature = JSON.stringify(body);
    if (lastBody.current !== null && lastBody.current !== signature) key.renew();
    lastBody.current = signature;
    create.mutate({ body, idempotencyKey: key.current() });
  }

  if (sent) {
    return (
      <div className="feedback-dialog">
        <p role="status" className="feedback-dialog__thanks">
          {t('thanks.report')}
        </p>
        <div className="ui-dialog__actions">
          <Button ref={thanksClose} onClick={onClose}>
            {t('thanks.close')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form className="feedback-dialog" onSubmit={onSubmit} noValidate>
      <p className="feedback-dialog__readonly">
        <span className="visually-hidden">{t('report.field')}: </span>
        {fieldLabel}
      </p>
      <TextAreaWithCounter
        label={t('report.descriptionLabel')}
        requiredMarker="*"
        hint={t('report.descriptionHint')}
        value={text}
        onChange={setText}
        limit={FEEDBACK_LIMITS.textMax}
        formatCounter={(count, max) => t('dialog.counter', { count, max })}
        overLimitMessage={t('dialog.limit', { max: FEEDBACK_LIMITS.textMax })}
        error={textError}
        required
        disabled={create.isPending}
      />
      <Checkbox
        label={t('report.allowPage')}
        hint={t('report.allowPageHint')}
        checked={allowPage}
        onChange={(event) => {
          setAllowPage(event.target.checked);
        }}
        disabled={create.isPending}
      />
      {create.isError ? (
        <Alert tone="danger">{tt(feedbackErrorKey(create.error, 'report'))}</Alert>
      ) : null}
      <div className="ui-dialog__actions">
        <Button
          type="submit"
          disabled={over}
          loading={create.isPending}
          loadingLabel={t('report.sending')}
        >
          {t('report.submit')}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={create.isPending}>
          {t('report.cancel')}
        </Button>
      </div>
    </form>
  );
}
