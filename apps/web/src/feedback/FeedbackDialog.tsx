// General feedback dialog [US-072] [FR-211] [NFR-022] (CL-17): category (required), text of 1 to 2,000 code points with
// a live counter, the over-limit error ("The limit is 2,000 characters") with Send disabled, then the thanks message.
// The native modal dialog traps focus and returns it to the opener; errors are text, never colour only.
import {
  FEEDBACK_GENERAL_CATEGORIES,
  FEEDBACK_LIMITS,
  sanitiseFeedbackText,
} from '@truffe-pet-health/shared/feedback/limits';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Dialog,
  SegmentedControl,
  TextAreaWithCounter,
} from '../components/ui/index.ts';
import { codePointLength } from '../components/ui/TextAreaWithCounter.tsx';
import { useCreateFeedback, useIdempotencyKey } from './api.ts';
import { feedbackErrorKey, useScreenPattern } from './support.ts';
import '../styles/feedback.css';

type Category = (typeof FEEDBACK_GENERAL_CATEGORIES)[number];
type Translate = (key: string, options?: Record<string, unknown>) => string;

export interface FeedbackDialogProps {
  open: boolean;
  onClose: () => void;
}

export function FeedbackDialog({ open, onClose }: FeedbackDialogProps): ReactElement {
  const { t } = useTranslation('feedback');
  return (
    <Dialog open={open} onClose={onClose} title={t('dialog.title')}>
      <FeedbackForm onClose={onClose} />
    </Dialog>
  );
}

function FeedbackForm({ onClose }: { onClose: () => void }): ReactElement {
  const { t } = useTranslation('feedback');
  const tt = t as unknown as Translate;
  const screen = useScreenPattern();
  const key = useIdempotencyKey();
  const lastBody = useRef<string | null>(null);
  const [category, setCategory] = useState<Category | ''>('');
  const [text, setText] = useState('');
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
  const categoryError = submitted && category === '' ? t('dialog.categoryRequired') : null;
  const textError =
    submitted && sanitiseFeedbackText(text) === '' ? t('dialog.textRequired') : null;

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    setSubmitted(true);
    if (category === '' || sanitiseFeedbackText(text) === '' || over) return;
    const body = {
      category,
      text: sanitiseFeedbackText(text),
      ...(screen ? { context: { screen } } : {}),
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
          {t('thanks.title')}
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
      <p className="feedback-dialog__intro">{t('dialog.intro')}</p>
      <div className="feedback-dialog__field">
        <SegmentedControl<Category | ''>
          legend={
            <>
              {t('dialog.categoryLegend')}
              <span aria-hidden="true"> *</span>
            </>
          }
          options={FEEDBACK_GENERAL_CATEGORIES.map((value) => ({
            value,
            label: tt(`categories.${value}`),
          }))}
          value={category}
          onChange={setCategory}
          disabled={create.isPending}
        />
        {categoryError ? (
          <p className="ui-field__error" role="alert">
            {categoryError}
          </p>
        ) : null}
      </div>
      <TextAreaWithCounter
        label={t('dialog.textLabel')}
        requiredMarker="*"
        hint={t('dialog.textHint')}
        value={text}
        onChange={setText}
        limit={FEEDBACK_LIMITS.textMax}
        formatCounter={(count, max) => t('dialog.counter', { count, max })}
        overLimitMessage={t('dialog.limit', { max: FEEDBACK_LIMITS.textMax })}
        error={textError}
        required
        disabled={create.isPending}
      />
      {create.isError ? (
        <Alert tone="danger">{tt(feedbackErrorKey(create.error, 'dialog'))}</Alert>
      ) : null}
      <div className="ui-dialog__actions">
        <Button
          type="submit"
          disabled={over}
          loading={create.isPending}
          loadingLabel={t('dialog.sending')}
        >
          {t('dialog.submit')}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={create.isPending}>
          {t('dialog.cancel')}
        </Button>
      </div>
    </form>
  );
}
