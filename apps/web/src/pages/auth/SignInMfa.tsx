// MFA challenge step of sign-in [US-006] [FR-013] [FR-007] [NFR-022].
// A wrong code is refused (stay on the step); an expired challenge (Cognito session) restarts sign-in.
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { useAuth } from '../../auth/AuthProvider.tsx';
import { AuthFlowError } from '../../auth/errors.ts';
import { confirmTotpSignIn } from '../../auth/session.ts';
import { Alert, AuthCard, Button, FormErrorSummary, OtpInput } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { safeReturnTo } from './SignIn.tsx';

const MfaFormSchema = z.object({ code: z.string().regex(/^\d{6}$/) });

export function SignInMfa(): ReactElement {
  const { t } = useTranslation(['auth', 'errors']);
  const navigate = useNavigate();
  const location = useLocation();
  const { refresh } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const target = safeReturnTo((location.state as { returnTo?: string } | null)?.returnTo);

  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [isSubmitting, setSubmitting] = useState(false);

  const codeError = invalid ? t('errors:field.codeFormat') : undefined;

  const onValid = async (): Promise<void> => {
    setServerError(null);
    if (!MfaFormSchema.safeParse({ code }).success) {
      setInvalid(true);
      setFocusSignal((n) => n + 1);
      return;
    }
    setInvalid(false);
    setSubmitting(true);
    try {
      const { step } = await confirmTotpSignIn(code);
      if (step !== 'DONE') {
        setServerError(t('errors:unknown'));
        return;
      }
      await refresh();
      void navigate(target, { replace: true });
    } catch (error) {
      if (error instanceof AuthFlowError && error.code === 'INVALID_CREDENTIALS') {
        // The challenge session is no longer valid: start over.
        void navigate('/sign-in?expired=1', { replace: true });
        return;
      }
      setCode('');
      setServerError(t(`errors:${error instanceof AuthFlowError ? error.messageKey : 'unknown'}`));
    } finally {
      setSubmitting(false);
    }
  };

  const offline = useOfflineAwareSubmit(onValid);

  return (
    <AuthCard
      title={t('auth:mfaChallenge.title')}
      intro={t('auth:mfaChallenge.body')}
      footer={<Link to="/sign-in">{t('auth:mfaChallenge.cancel')}</Link>}
    >
      <FormErrorSummary
        title={t('errors:validation')}
        errors={codeError ? [{ fieldId: 'mfa-code', message: codeError }] : []}
        focusSignal={focusSignal}
      />
      {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
      {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
      <form
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void offline.submit();
        }}
      >
        <OtpInput
          id="mfa-code"
          label={t('auth:fields.mfaCode')}
          value={code}
          onValueChange={setCode}
          error={codeError}
        />
        <Button
          type="submit"
          loading={isSubmitting}
          loadingLabel={t('auth:signIn.submitting')}
          disabled={offline.disabled}
        >
          {t('auth:mfaChallenge.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}

export default SignInMfa;
