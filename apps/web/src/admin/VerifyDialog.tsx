// "Mark verified" dialog [US-069] [FR-203] [NFR-022] (CL-29): rules checked, source (3 to 200 characters), optional note.
// Today's date and the staff name are set by the server. One `Idempotency-Key` per submission (renewed whenever the request changes).
import { RULES_LIMITS } from '@truffe-pet-health/shared/rules/limits';
import { RULE_CODES } from '@truffe-pet-health/shared/rules/version';
import { VerificationRequestSchema } from '@truffe-pet-health/shared/api/rules';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { useIdempotencyKey } from '../api/reminders.ts';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  TextAreaWithCounter,
  TextField,
} from '../components/ui/index.ts';
import { errorText } from '../pages/settings/messages.ts';
import '../styles/admin-governance.css';
import { useVerifyRules, type RulesVersionView } from './api-rules.ts';

export interface VerifyDialogProps {
  open: boolean;
  onClose: () => void;
  view: RulesVersionView;
  onVerified: (view: RulesVersionView) => void;
}

export function VerifyDialog({ open, onClose, view, onVerified }: VerifyDialogProps): ReactElement {
  const { t } = useTranslation(['rules', 'errors', 'feedback']);
  const verify = useVerifyRules();
  const key = useIdempotencyKey();
  const sourceRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [source, setSource] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ rules?: string; source?: string; note?: string }>({});

  // Any change of the request (rules, source, note) makes the next submission a new request (new key).
  useEffect(() => {
    key.renew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, source, note]);

  const toggle = (code: string): void =>
    setSelected((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
    );

  function onSubmit(event: FormEvent): void {
    event.preventDefault();
    verify.reset();
    const parsed = VerificationRequestSchema.safeParse({
      ruleCodes: selected,
      source,
      ...(note.trim() === '' ? {} : { note }),
    });
    if (!parsed.success) {
      const found: typeof errors = {};
      for (const issue of parsed.error.issues) {
        const head = String(issue.path[0]);
        if (head === 'ruleCodes') found.rules ??= t('rules:admin.verify.selectOne');
        else if (head === 'source') found.source ??= t('rules:admin.verify.sourceHint');
        else found.note ??= t('feedback:dialog.limit', { max: RULES_LIMITS.noteMax });
      }
      setErrors(found);
      return;
    }
    setErrors({});
    verify.mutate(
      { version: view.version, body: parsed.data, idempotencyKey: key.current() },
      {
        onSuccess: (updated) => {
          key.renew();
          setSelected([]);
          setSource('');
          setNote('');
          onVerified(updated);
        },
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      busy={verify.isPending}
      initialFocusRef={sourceRef}
      title={t('rules:admin.verify.title')}
      description={t('rules:admin.verify.intro')}
    >
      <form className="admin-ai__form" onSubmit={onSubmit} noValidate>
        <fieldset
          className="admin-ai__fieldset"
          aria-describedby={errors.rules ? 'verify-rules-error' : undefined}
        >
          <legend>{t('rules:admin.verify.rules')}</legend>
          {RULE_CODES.map((code) => (
            <Checkbox
              key={code}
              label={`${code} · ${t(`rules:ruleLabel.${code}`)}`}
              checked={selected.includes(code)}
              onChange={() => toggle(code)}
            />
          ))}
          {errors.rules ? (
            <p id="verify-rules-error" className="admin-ai__note" role="alert">
              {errors.rules}
            </p>
          ) : null}
        </fieldset>
        <TextField
          ref={sourceRef}
          label={t('rules:admin.verify.source')}
          hint={t('rules:admin.verify.sourceHint')}
          value={source}
          error={errors.source}
          onChange={(event) => setSource(event.target.value)}
        />
        <TextAreaWithCounter
          label={t('rules:admin.verify.note')}
          value={note}
          onChange={setNote}
          limit={RULES_LIMITS.noteMax}
          rows={3}
          formatCounter={(count, limit) => t('feedback:dialog.counter', { count, max: limit })}
          overLimitMessage={t('feedback:dialog.limit', { max: RULES_LIMITS.noteMax })}
          error={errors.note}
        />
        {verify.isError ? <Alert tone="danger">{errorText(t, verify.error)}</Alert> : null}
        <div className="admin-ai__actions">
          <Button
            type="submit"
            loading={verify.isPending}
            loadingLabel={t('rules:admin.verify.submit')}
          >
            {t('rules:admin.verify.submit')}
          </Button>
          <Button variant="secondary" onClick={onClose} disabled={verify.isPending}>
            {t('rules:admin.verify.cancel')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
