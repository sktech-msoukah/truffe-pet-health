// Forgot-password page [US-004] [FR-009] [NFR-022]: the same neutral confirmation for any
// address (no account enumeration); only the global e-mail cap and network errors differ.
import { EmailSchema } from '@truffe-pet-health/shared/api/auth';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AuthFlowError } from '../../auth/errors.ts';
import { requestPasswordReset } from '../../auth/session.ts';
import { Alert, AuthCard, Button, FormErrorSummary, TextField } from '../../components/ui/index.ts';

type Outcome = 'idle' | 'sent' | 'unavailable' | 'network';

export function ForgotPassword(): ReactElement {
  const { t } = useTranslation(['auth', 'errors']);
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>('idle');

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const parsed = EmailSchema.safeParse(email);
    if (!parsed.success) {
      setFieldError(t('errors:field.emailInvalid'));
      setFocusSignal((n) => n + 1);
      return;
    }
    setFieldError(null);
    setPending(true);
    try {
      await requestPasswordReset(parsed.data);
      setOutcome('sent');
    } catch (error) {
      const code = error instanceof AuthFlowError ? error.code : 'UNKNOWN';
      if (code === 'RATE_LIMITED') setOutcome('unavailable');
      else if (code === 'NETWORK') setOutcome('network');
      else setOutcome('sent'); // Neutral for every other outcome (FR-009).
    } finally {
      setPending(false);
    }
  }

  const resetLink = { pathname: '/reset-password' };

  return (
      <AuthCard
        title={t('auth:forgot.title')}
        intro={t('auth:forgot.body')}
        footer={<Link to="/sign-in">{t('auth:forgot.backToSignIn')}</Link>}
      >
        <form onSubmit={(e) => void onSubmit(e)} noValidate className="auth-form">
          <FormErrorSummary
            title={t('errors:validation')}
            focusSignal={focusSignal}
            errors={fieldError ? [{ fieldId: 'forgot-email', message: fieldError }] : []}
          />
          <TextField
            id="forgot-email"
            name="email"
            type="email"
            label={t('auth:fields.email')}
            autoComplete="email"
            inputMode="email"
            required
            value={email}
            error={fieldError}
            onChange={(e) => setEmail(e.target.value)}
          />
          <Button type="submit" loading={pending} loadingLabel={t('auth:forgot.submit')}>
            {t('auth:forgot.submit')}
          </Button>
        </form>
        <div aria-live="polite">
          {outcome === 'sent' ? (
            <Alert tone="success">
              <p>{t('auth:forgot.sent')}</p>
              <Link to={resetLink} state={{ email }}>
                {t('auth:reset.title')}
              </Link>
            </Alert>
          ) : null}
          {outcome === 'unavailable' ? (
            <Alert tone="danger">{t('errors:emailDeliveryUnavailable')}</Alert>
          ) : null}
          {outcome === 'network' ? <Alert tone="danger">{t('errors:network')}</Alert> : null}
        </div>
      </AuthCard>
  );
}
