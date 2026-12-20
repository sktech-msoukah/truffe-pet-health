// Sign-in page [US-003] [US-002] [US-006] [FR-004] [FR-007] [FR-008] [FR-013] [NFR-022].
// One generic message for every credential failure (no enumeration, FR-007); lockout message
// from the pre-auth trigger (FR-008); unconfirmed account → verify step; TOTP → MFA step.
import { EmailSchema } from '@truffe-pet-health/shared';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { useAuth } from '../../auth/AuthProvider.tsx';
import { AuthFlowError } from '../../auth/errors.ts';
import { signInWithPassword } from '../../auth/session.ts';
import {
  Alert,
  AuthCard,
  Button,
  FormErrorSummary,
  PasswordField,
  TextField,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';

export const DEFAULT_AFTER_SIGN_IN = '/app';

/** Same-origin relative paths only (`/x`, never `//host` or `/\host`); anything else → `/app`. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return DEFAULT_AFTER_SIGN_IN;
  if (value.startsWith('//') || value.startsWith('/\\')) return DEFAULT_AFTER_SIGN_IN;
  for (const ch of value) {
    if (ch.charCodeAt(0) < 0x20) return DEFAULT_AFTER_SIGN_IN;
  }
  return value;
}

const REQUIRED = 'required';
const SignInFormSchema = z.object({
  email: z.string().trim().min(1, REQUIRED).pipe(EmailSchema),
  password: z.string().min(1, REQUIRED),
});
interface SignInForm {
  email: string;
  password: string;
}

interface LocationState {
  passwordReset?: boolean;
  from?: { pathname?: string; search?: string; hash?: string };
}

export function SignIn(): ReactElement {
  const { t } = useTranslation(['auth', 'errors']);
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { refresh } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);

  const from = (location.state as LocationState | null)?.from;
  const target = safeReturnTo(
    params.get('returnTo') ??
      (from?.pathname ? `${from.pathname}${from.search ?? ''}${from.hash ?? ''}` : undefined),
  );

  const [values, setValues] = useState<SignInForm>({ email: '', password: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof SignInForm, string>>>({});
  const [isSubmitting, setSubmitting] = useState(false);

  const fieldMessage = (message: string | undefined): string | undefined => {
    if (!message) return undefined;
    return message === REQUIRED ? t('errors:field.required') : t('errors:field.emailInvalid');
  };
  const emailError = fieldMessage(errors.email);
  const passwordError = fieldMessage(errors.password);

  const onValid = async (): Promise<void> => {
    setServerError(null);
    const parsed = SignInFormSchema.safeParse(values);
    if (!parsed.success) {
      const next: Partial<Record<keyof SignInForm, string>> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0] === 'password' ? 'password' : 'email';
        next[key] ??= issue.message;
      }
      setErrors(next);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    const email = parsed.data.email;
    setSubmitting(true);
    try {
      const { step } = await signInWithPassword(email, values.password);
      if (step === 'DONE') {
        await refresh();
        void navigate(target, { replace: true });
      } else if (step === 'CONFIRM_SIGN_IN_WITH_TOTP_CODE') {
        void navigate('/sign-in/mfa', {
          state: {
            from: location.state ? (location.state as LocationState).from : undefined,
            returnTo: target,
          },
        });
      } else if (step === 'CONFIRM_SIGN_UP') {
        void navigate('/verify-email', { state: { email } });
      } else {
        setServerError(t('errors:unknown'));
      }
    } catch (error) {
      if (error instanceof AuthFlowError && error.needsVerification) {
        void navigate('/verify-email', { state: { email } });
        return;
      }
      setServerError(t(`errors:${error instanceof AuthFlowError ? error.messageKey : 'unknown'}`));
    } finally {
      setSubmitting(false);
    }
  };

  const offline = useOfflineAwareSubmit(onValid);
  const summary = [
    ...(emailError ? [{ fieldId: 'signin-email', message: emailError }] : []),
    ...(passwordError ? [{ fieldId: 'signin-password', message: passwordError }] : []),
  ];

  const notice = params.get('expired')
    ? t('auth:signIn.sessionExpired')
    : params.get('verified')
      ? t('auth:signIn.verified')
      : params.get('reset') || (location.state as LocationState | null)?.passwordReset === true
        ? t('auth:signIn.passwordReset')
        : null;

  return (
    <AuthCard
      title={t('auth:signIn.title')}
      footer={
        <>
          <p>
            <Link to="/forgot-password">{t('auth:signIn.forgot')}</Link>
          </p>
          <p>
            {t('auth:signIn.noAccount')} <Link to="/sign-up">{t('auth:signIn.signUpLink')}</Link>
          </p>
        </>
      }
    >
      {notice ? <Alert tone="info">{notice}</Alert> : null}
      <FormErrorSummary title={t('errors:validation')} errors={summary} focusSignal={focusSignal} />
      {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
      {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
      <form
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void offline.submit();
        }}
      >
        <TextField
          id="signin-email"
          label={t('auth:fields.email')}
          type="email"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          error={emailError}
          value={values.email}
          onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
        />
        <PasswordField
          id="signin-password"
          label={t('auth:fields.password')}
          autoComplete="current-password"
          showLabel={t('auth:fields.showPassword')}
          hideLabel={t('auth:fields.hidePassword')}
          error={passwordError}
          value={values.password}
          onChange={(e) => setValues((v) => ({ ...v, password: e.target.value }))}
        />
        <Button
          type="submit"
          loading={isSubmitting}
          loadingLabel={t('auth:signIn.submitting')}
          disabled={offline.disabled}
        >
          {t('auth:signIn.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}

export default SignIn;
