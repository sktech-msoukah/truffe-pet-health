// Verify e-mail page [US-002] [FR-004] [FR-039] [NFR-022].
// `confirmSignUp` with the 6-digit code, resend through `POST /v1/auth/resend-code` (neutral
// answer), "try again later" on 429, "sign up again" hint when the pending sign-up expired.
import { ResendAcceptedSchema } from '@truffe-pet-health/shared/api/auth';
import { useState, type FormEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { ApiClientError, apiRequest } from '../../api/client.ts';
import { AuthFlowError } from '../../auth/errors.ts';
import { confirmSignUpCode } from '../../auth/session.ts';
import { Alert, AuthCard, Button, OtpInput } from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { currentLang } from '../../i18n/index.ts';

const CODE_LENGTH = 6;
const REQUIRED_MARK = '*';

interface Notice {
  tone: 'success' | 'warning' | 'danger';
  text: string;
}

export function VerifyEmail(): ReactElement {
  const { t, i18n } = useTranslation(['auth', 'errors']);
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const navState = location.state as { fromSignUp?: boolean; email?: string } | null;
  const email = (navState?.email ?? params.get('email') ?? '').trim();
  const fromSignUp = navState?.fromSignUp === true;
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | undefined>();
  const [notice, setNotice] = useState<Notice | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [signUpAgain, setSignUpAgain] = useState(false);

  const verify = async (): Promise<void> => {
    setNotice(null);
    setSignUpAgain(false);
    setCodeError(undefined);
    if (!/^\d{6}$/.test(code)) {
      setCodeError(t('errors:field.codeFormat'));
      return;
    }
    setSubmitting(true);
    try {
      await confirmSignUpCode(email, code);
      await navigate('/sign-in?verified=1');
    } catch (error) {
      if (error instanceof AuthFlowError) {
        if (error.code === 'CODE_MISMATCH') setCodeError(t(`errors:${error.messageKey}`));
        else {
          setNotice({ tone: 'danger', text: t(`errors:${error.messageKey}`) });
          if (error.code === 'CODE_EXPIRED' || error.code === 'INVALID_CREDENTIALS')
            setSignUpAgain(true);
        }
      } else {
        setNotice({ tone: 'danger', text: t('errors:unknown') });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const resend = async (): Promise<void> => {
    setNotice(null);
    setResending(true);
    try {
      await apiRequest('/v1/auth/resend-code', {
        method: 'POST',
        body: { email, locale: currentLang(i18n) },
        schema: ResendAcceptedSchema,
        anonymous: true,
      });
      setNotice({ tone: 'success', text: t('auth:verify.resent') });
    } catch (error) {
      if (
        error instanceof ApiClientError &&
        (error.status === 429 || error.code === 'RATE_LIMITED')
      ) {
        setNotice({ tone: 'warning', text: t('auth:verify.resendLimit') });
      } else if (error instanceof ApiClientError && error.status === 503) {
        setNotice({ tone: 'danger', text: t('errors:emailDeliveryUnavailable') });
      } else if (error instanceof ApiClientError && error.code === 'NETWORK') {
        setNotice({ tone: 'danger', text: t('errors:network') });
      } else {
        setNotice({ tone: 'danger', text: t('errors:unknown') });
      }
    } finally {
      setResending(false);
    }
  };

  const verifySubmit = useOfflineAwareSubmit(verify);
  const resendSubmit = useOfflineAwareSubmit(resend);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void verifySubmit.submit();
  };

  return (
    <AuthCard
      title={t('auth:verify.title')}
      intro={email ? t('auth:verify.body', { email }) : t('auth:verify.bodyNoEmail')}
    >
      <form onSubmit={onSubmit} noValidate className="auth-form">
        {fromSignUp ? <Alert tone="info">{t('auth:signUp.neutral')}</Alert> : null}
        {notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null}
        {(verifySubmit.offlineMessage ?? resendSubmit.offlineMessage) ? (
          <Alert tone="warning">{verifySubmit.offlineMessage ?? resendSubmit.offlineMessage}</Alert>
        ) : null}
        <OtpInput
          label={t('auth:fields.code')}
          length={CODE_LENGTH}
          required
          requiredMarker={REQUIRED_MARK}
          value={code}
          onValueChange={setCode}
          error={codeError}
        />
        <Button
          type="submit"
          loading={submitting}
          loadingLabel={t('auth:verify.submitting')}
          aria-disabled={verifySubmit.disabled || undefined}
        >
          {t('auth:verify.submit')}
        </Button>
        <Button
          variant="secondary"
          loading={resending}
          disabled={email === ''}
          aria-disabled={resendSubmit.disabled || undefined}
          onClick={() => void resendSubmit.submit()}
        >
          {t('auth:verify.resend')}
        </Button>
      </form>
      {signUpAgain ? (
        <p className="auth-card__hint">
          {t('auth:verify.recordExpired')} <Link to="/sign-up">{t('auth:verify.signUpAgain')}</Link>
        </p>
      ) : null}
    </AuthCard>
  );
}

export default VerifyEmail;
