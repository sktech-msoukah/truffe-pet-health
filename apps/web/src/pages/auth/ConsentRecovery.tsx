// Consent recovery [US-002] [US-015] [FR-003] [FR-006] [NFR-022] (CL-19, N1-d): shown when an API
// call answered 409 TERMS_ACCEPTANCE_REQUIRED / consents_missing. Same consent rules as sign-up
// (shared `ConsentsRequestSchema`), then the user continues to the page they asked for.
import { ConsentsRequestSchema, type ConsentsRequest } from '@truffe-pet-health/shared/api/me';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState, type FormEvent, type ReactElement } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { ApiClientError, apiRequest } from '../../api/client.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import {
  Alert,
  AuthCard,
  Button,
  Checkbox,
  FormErrorSummary,
  type FormErrorItem,
} from '../../components/ui/index.ts';
import { useOfflineAwareSubmit } from '../../forms/useOfflineAwareSubmit.ts';
import { currentLang } from '../../i18n/index.ts';
import { safeReturnTo } from './SignIn.tsx';

const REQUIRED_MARK = '*';
type FieldName = 'acceptTerms' | 'acceptPrivacy' | 'ageConfirmed';
const FIELD_IDS: Record<FieldName, string> = {
  acceptTerms: 'consent-terms',
  acceptPrivacy: 'consent-privacy',
  ageConfirmed: 'consent-age',
};
const FIELD_ORDER: FieldName[] = ['acceptTerms', 'acceptPrivacy', 'ageConfirmed'];
const ERROR_KEYS: Record<
  FieldName,
  'field.termsRequired' | 'field.privacyRequired' | 'field.ageRequired'
> = {
  acceptTerms: 'field.termsRequired',
  acceptPrivacy: 'field.privacyRequired',
  ageConfirmed: 'field.ageRequired',
};

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function ConsentRecovery(): ReactElement {
  const { t, i18n } = useTranslation(['auth', 'errors']);
  const { status, clearConsentsRequired } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [accepted, setAccepted] = useState<Record<FieldName, boolean>>({
    acceptTerms: false,
    acceptPrivacy: false,
    ageConfirmed: false,
  });
  const [errors, setErrors] = useState<Partial<Record<FieldName, boolean>>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [focusSignal, setFocusSignal] = useState(0);

  const from = (
    location.state as { from?: { pathname?: string; search?: string; hash?: string } } | null
  )?.from;
  const target = safeReturnTo(
    from?.pathname ? `${from.pathname}${from.search ?? ''}${from.hash ?? ''}` : undefined,
  );

  const send = useCallback(async (): Promise<void> => {
    setServerError(null);
    const timeZone = browserTimeZone();
    const parsed = ConsentsRequestSchema.safeParse({
      ...accepted,
      locale: currentLang(i18n),
      ...(timeZone ? { timeZone } : {}),
    });
    if (!parsed.success) {
      const next: Partial<Record<FieldName, boolean>> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field === 'string' && field in FIELD_IDS) next[field as FieldName] = true;
      }
      setErrors(next);
      setFocusSignal((n) => n + 1);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      const body: ConsentsRequest = parsed.data;
      await apiRequest('/v1/me/consents', { method: 'POST', body });
      clearConsentsRequired();
      await queryClient.invalidateQueries();
      await navigate(target, { replace: true });
    } catch (error) {
      setServerError(
        error instanceof ApiClientError && error.code !== 'UNKNOWN' && error.code !== 'NETWORK'
          ? t(`errors:${error.messageKey}` as 'errors:unknown', {
              defaultValue: t('auth:consentRecovery.failed'),
            })
          : t('auth:consentRecovery.failed'),
      );
      setFocusSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  }, [accepted, i18n, t, queryClient, clearConsentsRequired, navigate, target]);

  const offline = useOfflineAwareSubmit(send);

  if (status === 'signedOut') return <Navigate to="/sign-in" replace state={{ from: location }} />;

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void offline.submit();
  };
  const message = (field: FieldName): string | undefined =>
    errors[field] ? t(`errors:${ERROR_KEYS[field]}`) : undefined;
  const summary: FormErrorItem[] = FIELD_ORDER.filter((f) => errors[f]).map((f) => ({
    fieldId: FIELD_IDS[f],
    message: message(f),
  }));
  const set = (field: FieldName) => (e: { target: { checked: boolean } }) =>
    setAccepted((prev) => ({ ...prev, [field]: e.target.checked }));

  return (
    <AuthCard title={t('auth:consentRecovery.title')} intro={t('auth:consentRecovery.intro')}>
      <form onSubmit={onSubmit} noValidate className="auth-form">
        <FormErrorSummary
          title={t('errors:validation')}
          errors={summary}
          focusSignal={focusSignal}
        />
        {serverError ? <Alert tone="danger">{serverError}</Alert> : null}
        {offline.offlineMessage ? <Alert tone="warning">{offline.offlineMessage}</Alert> : null}
        <Checkbox
          id={FIELD_IDS.acceptTerms}
          required
          requiredMarker={REQUIRED_MARK}
          checked={accepted.acceptTerms}
          onChange={set('acceptTerms')}
          error={message('acceptTerms')}
          label={
            <Trans
              t={t}
              i18nKey="auth:signUp.acceptTerms"
              components={{ terms: <Link to="/legal/terms" target="_blank" rel="noopener" /> }}
            />
          }
        />
        <Checkbox
          id={FIELD_IDS.acceptPrivacy}
          required
          requiredMarker={REQUIRED_MARK}
          checked={accepted.acceptPrivacy}
          onChange={set('acceptPrivacy')}
          error={message('acceptPrivacy')}
          label={
            <Trans
              t={t}
              i18nKey="auth:signUp.acceptPrivacy"
              components={{ privacy: <Link to="/legal/privacy" target="_blank" rel="noopener" /> }}
            />
          }
        />
        <Checkbox
          id={FIELD_IDS.ageConfirmed}
          required
          requiredMarker={REQUIRED_MARK}
          checked={accepted.ageConfirmed}
          onChange={set('ageConfirmed')}
          error={message('ageConfirmed')}
          label={t('auth:signUp.ageConfirmed')}
        />
        <Button
          type="submit"
          loading={submitting}
          loadingLabel={t('auth:consentRecovery.submitting')}
          aria-disabled={offline.disabled || undefined}
        >
          {t('auth:consentRecovery.submit')}
        </Button>
      </form>
    </AuthCard>
  );
}

export default ConsentRecovery;
