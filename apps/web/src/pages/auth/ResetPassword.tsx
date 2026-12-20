// Reset-password page [US-004] [FR-002] [FR-009] [CL-05] [NFR-022]: code + new password.
// Success → /sign-in with `state.passwordReset` (all sessions were ended by Cognito).
import { PasswordSchema } from '@truffe-pet-health/shared/api/auth';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { AuthFlowError, type ErrorMessageKey } from '../../auth/errors.ts';
import { confirmPasswordReset } from '../../auth/session.ts';
import {
  Alert,
  AuthCard,
  Button,
  FormErrorSummary,
  OtpInput,
  PasswordField,
  PasswordRules,
  TextField,
} from '../../components/ui/index.ts';

const CODE_LENGTH = 6;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function initialEmail(state: unknown, search: string): string {
  if (typeof state === 'object' && state !== null && 'email' in state) {
    const value = state.email;
    if (typeof value === 'string') return value;
  }
  return new URLSearchParams(search).get('email') ?? '';
}

export function ResetPassword(): ReactElement {
  const { t } = useTranslation(['auth', 'errors']);
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState(() => initialEmail(location.state, location.search));
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<ErrorMessageKey | null>(null);
  const [expired, setExpired] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);
  const [pending, setPending] = useState(false);

  const rules = [
    { id: 'length', label: t('auth:passwordRules.length'), met: [...password].length >= 12 },
    { id: 'letter', label: t('auth:passwordRules.letter'), met: /\p{L}/u.test(password) },
    { id: 'digit', label: t('auth:passwordRules.digit'), met: /[0-9]/.test(password) },
  ];

  async function onSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const next: Record<string, string> = {};
    const trimmed = email.trim().toLowerCase();
    if (!EMAIL_RE.test(trimmed)) next['reset-email'] = t('errors:field.emailInvalid');
    if (code.length !== CODE_LENGTH) next['reset-code'] = t('errors:field.codeFormat');
    if (!PasswordSchema.safeParse(password).success) {
      next['reset-password'] = t('errors:field.passwordRule');
    }
    setErrors(next);
    setFormError(null);
    setExpired(false);
    if (Object.keys(next).length > 0) {
      setFocusSignal((n) => n + 1);
      return;
    }
    setPending(true);
    try {
      await confirmPasswordReset(trimmed, code, password);
      void navigate('/sign-in', { replace: true, state: { passwordReset: true } });
    } catch (error) {
      if (error instanceof AuthFlowError) {
        if (error.code === 'CODE_EXPIRED') setExpired(true);
        else if (error.code === 'PASSWORD_POLICY') {
          setErrors({ 'reset-password': t('errors:field.passwordRule') });
          setFocusSignal((n) => n + 1);
        } else if (error.code === 'CODE_MISMATCH') {
          setErrors({ 'reset-code': t('errors:codeMismatch') });
          setFocusSignal((n) => n + 1);
        } else setFormError(error.messageKey);
      } else setFormError('unknown');
    } finally {
      setPending(false);
    }
  }

  const summary = Object.entries(errors).map(([fieldId, message]) => ({ fieldId, message }));

  return (
    <AuthCard
      title={t('auth:reset.title')}
      intro={t('auth:reset.body')}
      footer={<Link to="/sign-in">{t('auth:forgot.backToSignIn')}</Link>}
    >
      <form onSubmit={(e) => void onSubmit(e)} noValidate className="auth-form">
        <FormErrorSummary
          title={t('errors:validation')}
          focusSignal={focusSignal}
          errors={summary}
        />
        <TextField
          id="reset-email"
          name="email"
          type="email"
          label={t('auth:fields.email')}
          autoComplete="email"
          inputMode="email"
          required
          value={email}
          error={errors['reset-email']}
          onChange={(e) => setEmail(e.target.value)}
        />
        <OtpInput
          id="reset-code"
          name="code"
          label={t('auth:fields.code')}
          length={CODE_LENGTH}
          required
          value={code}
          error={errors['reset-code']}
          onValueChange={setCode}
        />
        <PasswordField
          id="reset-password"
          name="newPassword"
          label={t('auth:fields.newPassword')}
          autoComplete="new-password"
          required
          showLabel={t('auth:fields.showPassword')}
          hideLabel={t('auth:fields.hidePassword')}
          value={password}
          error={errors['reset-password']}
          onChange={(e) => setPassword(e.target.value)}
        />
        <PasswordRules
          title={t('auth:passwordRules.title')}
          rules={rules}
          metLabel={t('auth:passwordRules.met')}
          unmetLabel={t('auth:passwordRules.unmet')}
        />
        <div aria-live="polite">
          {expired ? (
            <Alert tone="danger">
              <p>{t('auth:reset.expired')}</p>
              <Link to="/forgot-password">{t('auth:reset.requestNew')}</Link>
            </Alert>
          ) : null}
          {formError ? <Alert tone="danger">{t(`errors:${formError}`)}</Alert> : null}
        </div>
        <Button type="submit" loading={pending} loadingLabel={t('auth:reset.submit')}>
          {t('auth:reset.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}
